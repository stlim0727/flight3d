import { loadSimulatorPreferences, saveSimulatorPreferences } from '../config/simulatorPreferences.js';
import { angleDelta, readGyroScreen, screenTilt } from './gyroOrientation.js';
import { detectGyroBrowser } from './gyroBrowser.js';
import { bindText, t, translateDOM } from '../i18n/index.js';

// Preserve full authority while giving a short thumb stick room for fine input.
// The radial deadzone avoids a discontinuity when crossing either axis.
export function shapeTouchStick(pitch, roll) {
  const magnitude = Math.hypot(pitch, roll);
  const deadzone = 0.06;
  if (magnitude <= deadzone) return [0, 0];
  const travel = (Math.min(1, magnitude) - deadzone) / (1 - deadzone);
  const response = 0.35 * travel + 0.65 * travel ** 3;
  return [pitch / magnitude * response, roll / magnitude * response];
}

/**
 * Map horizontal thumb drift on the helicopter collective track to anti-torque
 * yaw pedal input with a smooth deadzone so vertical collective drags do not
 * accidentally twist heading.
 */
export function computeHeliCollectiveYaw(dx, { maxDeflection = 48, deadzone = 0.14 } = {}) {
  if (!Number.isFinite(dx) || maxDeflection <= 0) return 0;
  const raw = Math.max(-1, Math.min(1, dx / maxDeflection));
  const abs = Math.abs(raw);
  if (abs <= deadzone) return 0;
  const rescaled = (abs - deadzone) / (1 - deadzone);
  return Math.sign(raw) * rescaled;
}

/**
 * Detect whether the device is a mobile or tablet form factor with gyroscope capabilities.
 */
export function isGyroSupportedDevice(win = globalThis.window, nav = globalThis.navigator) {
  if (typeof win === 'undefined' || !win || !win.DeviceOrientationEvent) return false;
  if (win.isSecureContext === false) return false;
  const ua = nav?.userAgent || '';
  const isMobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/i.test(ua) && (nav?.maxTouchPoints || 0) > 1);
  const isMobileClient = Boolean(nav?.userAgentData?.mobile);
  const hasTouch = Boolean(('ontouchstart' in win) || ((nav?.maxTouchPoints ?? 0) > 0));
  return (isMobileUA || isMobileClient) && hasTouch;
}

/**
 * TouchFlightControls.js
 * Comprehensive Mobile & Touchscreen Flight Control System
 * 
 * Features:
 * 1. Virtual Flight Stick (Right Thumb) - 2D Pitch (Elevator) & Roll (Aileron) with spring-centering
 * 2. Vertical Throttle Quadrant (Left Thumb) - 0% IDLE to 100% TOGA with detents & instant presets
 * 3. Rudder Pedals / Slider - Left/Right Yaw & Nosewheel Steering with auto-center
 * 4. Hydraulic Wheel Brakes - Touch-and-hold with visual active indicator
 * 5. Device Orientation Gyro Flight - Optional tilt-to-fly with zero-point calibration (iOS & Android)
 * 6. Quick Action Buttons - Gear, Flaps, Spoilers, Reverser, Camera, Gyro Toggle
 * 7. Modern Web Pointer Events & touch-action: none for zero-lag gesture immunity
 */
export class TouchFlightControls {
  constructor(flightControls, options = {}) {
    this.controls = flightControls;
    this.options = options;
    this.flightUi = options.flightUi ?? null;

    // Active state
    this.enabled = false;
    this.gyroActive = false;
    this.gyroAttempt = 0;
    this.gyroPending = false;
    this.gyroBrowser = 'other';
    this.handleOrientation = this.handleOrientation.bind(this);
    const gyroPreferences = loadSimulatorPreferences();
    this.gyroOrientation = gyroPreferences.gyroOrientation ?? 'auto';
    const isGyroDefault = options.gyroDefault !== undefined ? options.gyroDefault : isGyroSupportedDevice();
    this.gyroRequested = typeof gyroPreferences.gyroEnabled === 'boolean'
      ? gyroPreferences.gyroEnabled
      : Boolean(isGyroDefault);
    this.label = this.gyroRequested ? 'gyro.on' : 'gyro.off';
    this.onOptionsChange = options.onOptionsChange ?? null;
    this.gyroCalibration = null;
    this.gyroLockAttempt = 0;
    this.gyroOwnsLock = false;
    this.gyroLockQueue = Promise.resolve();
    this.onGyroScreenChange = () => this.recenterGyro();
    this.gyroNormPitch = 0;
    this.gyroNormRoll = 0;
    this.collectiveYawNorm = 0;

    // Virtual Stick State
    this.stickActive = false;
    this.stickPointerId = null;
    this.stickCenterX = 0;
    this.stickCenterY = 0;
    this.stickRadius = 60; // Max deflection in px
    this.stickCurrentX = 0;
    this.stickCurrentY = 0;
    this.stickGrabOffsetX = 0;
    this.stickGrabOffsetY = 0;
    this.stickNormPitch = 0;
    this.stickNormRoll = 0;

    // Rudder State
    this.rudderActive = false;
    this.rudderPointerId = null;
    this.rudderCenterX = 0;
    this.rudderMaxDeflection = 55; // px

    // Throttle Drag State
    this.throttleActive = false;
    this.throttlePointerId = null;
    this.throttleOriginX = 0;
    this.helicopterMode = false;
    this.heliCallbacks = {};
    this.heliActionBar = null;
    this.hoverRefLine = null;
    this.hoverRefNorm = 0.52;

    // DOM References
    this.overlay = null;
    this.stickZone = null;
    this.stickKnob = null;
    this.throttleTrack = null;
    this.throttleThumb = null;
    this.throttleFill = null;
    this.throttleReadout = null;
    this.rudderTrack = null;
    this.rudderThumb = null;
    this.brakeBtn = null;
    this.gyroBtn = null;
    this.fireBtn = null;
    this.targetBtn = null;

    // Auto-detect touchscreen environment or allow explicit toggle
    const isTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
    
    this.initDOM();
    this.registerPlannerElements();
    this.bindEvents();
    this.initGyroSettings();
    this.syncGyroUI();

    if (isTouch || (window.matchMedia?.('(min-width: 1025px)').matches && gyroPreferences.touchControls !== false)) {
      this.enable();
    }
  }

  registerPlannerElements() {
    if (!this.flightUi?.setElements || !this.overlay?.querySelector) return;
    const leftQuad = this.overlay.querySelector('.touch-quadrant.touch-left');
    const rightQuad = this.overlay.querySelector('.touch-quadrant.touch-right');
    const centerQuad = this.overlay.querySelector('.touch-quadrant.touch-center');
    const isActive = () => this.enabled && this.overlay?.style?.display !== 'none';
    const descriptors = [];
    if (leftQuad) {
      descriptors.push({
        id: 'touch-left',
        element: leftQuad,
        priority: 9500,
        preferredPosition: 'bottom-left',
        minWidth: 48,
        minHeight: 80,
        spill: 'never',
        reservePlayfield: true,
        isVisible: isActive,
      });
    }
    if (rightQuad) {
      descriptors.push({
        id: 'touch-right',
        element: rightQuad,
        priority: 9500,
        preferredPosition: 'bottom-right',
        minWidth: 48,
        minHeight: 80,
        spill: 'never',
        reservePlayfield: true,
        isVisible: isActive,
      });
    }
    if (centerQuad) {
      descriptors.push({
        id: 'touch-center',
        element: centerQuad,
        priority: 9490,
        preferredPosition: 'bottom-center',
        minWidth: 48,
        minHeight: 36,
        spill: 'never',
        reservePlayfield: true,
        isVisible: isActive,
      });
    }
    if (descriptors.length) {
      this.flightUi.setElements('touch-controls', descriptors);
    }
  }

  initDOM() {
    // Check if overlay already exists in DOM
    let el = document.getElementById('touch-controls-overlay');
    if (!el) {
      el = document.createElement('div');
      el.id = 'touch-controls-overlay';
      el.className = 'touch-controls-overlay';
      el.style.display = 'none';
      el.innerHTML = `
        <!-- Left Side: Throttle Quadrant & Quick Presets -->
        <div class="touch-quadrant touch-left">
          <div class="touch-throttle-card">
            <div class="touch-card-header">
              <span class="touch-label" data-key-hint="= / − · X / Z">THROTTLE</span>
              <span id="touch-thr-val" class="touch-value cyan">0%</span>
            </div>
            <div class="touch-throttle-body">
              <div class="touch-throttle-presets">
                <button type="button" class="btn-touch-preset" data-thr="1.0" title="TOGA 100%">TOGA</button>
                <button type="button" class="btn-touch-preset" data-thr="0.85" title="CLIMB 85%">CLB</button>
                <button type="button" class="btn-touch-preset" data-thr="0.55" title="APPROACH 55%">APP</button>
                <button type="button" class="btn-touch-preset" data-thr="0.0" title="IDLE 22%">IDLE</button>
              </div>
              <div id="touch-throttle-track" class="touch-throttle-track">
                <div id="touch-throttle-fill" class="touch-throttle-fill"></div>
                <div id="touch-throttle-thumb" class="touch-throttle-thumb">
                  <span class="thumb-grip"></span>
                </div>
                <div class="throttle-detent detent-toga" style="top: 0%;"></div>
                <div class="throttle-detent detent-clb" style="top: 15%;"></div>
                <div class="throttle-detent detent-app" style="top: 45%;"></div>
                <div class="throttle-detent detent-idle" style="top: 100%;"></div>
              </div>
            </div>
          </div>
        </div>

        <!-- Center Bottom: Rudder & Brakes Bar -->
        <div class="touch-quadrant touch-center">
          <!-- Hydraulic Wheel Brake Button -->
          <button type="button" id="touch-btn-brake" class="btn-touch-brake" title="휠 브레이크 (Hold to Brake)" data-i18n-title="wheel.brakes.hold.to.brake">
            <span class="brake-label">BRAKE</span>
            <span class="brake-sub" data-key-hint="SPACE">HOLD</span>
          </button>

          <!-- Rudder Slider -->
          <div class="touch-rudder-card">
            <div class="rudder-label-strip" data-key-hint="Q / E">
              <span>◄ L</span>
              <span id="touch-rudder-val">0°</span>
              <span>R ►</span>
            </div>
            <div id="touch-rudder-track" class="touch-rudder-track">
              <div class="rudder-center-notch"></div>
              <div id="touch-rudder-thumb" class="touch-rudder-thumb"></div>
            </div>
          </div>
        </div>

        <!-- Right Side: Virtual Stick & Secondary Controls -->
        <div class="touch-quadrant touch-right">
          <!-- Device tilt steering (relocated into the environment panel at boot) -->
          <div class="touch-weapon-row" aria-label="Air-to-air weapons" data-i18n-aria-label="weapons.controls">
            <button type="button" id="touch-btn-fire" class="btn-touch-pill touch-btn-weapon touch-btn-fire" title="발사 (Enter)" data-i18n-title="weapons.fire.tip" data-i18n="weapons.fire" data-key-hint="ENTER" hidden>FIRE MSL</button>
            <button type="button" id="touch-btn-gun" class="btn-touch-pill touch-btn-weapon" title="기관총 (공중 Space)" data-i18n-title="weapons.gun.tip" data-i18n="weapons.gun.fire" data-key-hint="SPACE" hidden>GUN</button>
            <button type="button" id="touch-btn-target" class="btn-touch-pill touch-btn-weapon" title="표적 전환 (N)" data-i18n-title="weapons.target.tip" data-i18n="weapons.target" data-key-hint="N" hidden>TGT</button>
          </div>
          <button type="button" id="touch-btn-gyro" class="btn-touch-pill" title="기기 기울기 자이로 센서 모드" data-i18n-title="gyroscope.device.tilt.mode">
            <span class="pill-icon">📱</span> GYRO
          </button>
          <button type="button" id="touch-btn-recenter" class="btn-touch-pill touch-btn-recenter" title="자이로 수평 영점 즉시 재설정" data-i18n-title="gyro.recenter" hidden>
            <span class="pill-icon">🎯</span> <span data-i18n="gyro.recenter">영점</span>
          </button>

          <!-- Virtual Flight Stick Yoke -->
          <div class="touch-stick-card">
            <div class="touch-card-header">
              <span class="touch-label" data-key-hint="W A S D / ↑ ← ↓ →">FLIGHT YOKE</span>
              <span id="touch-stick-telemetry" class="touch-value">P: 0° | R: 0°</span>
            </div>
            <div id="touch-stick-zone" class="touch-stick-zone">
              <div class="stick-crosshair-h"></div>
              <div class="stick-crosshair-v"></div>
              <div class="stick-boundary"></div>
              <div id="touch-stick-knob" class="touch-stick-knob">
                <div class="knob-ring"></div>
                <div class="knob-dot"></div>
              </div>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(el);
    translateDOM(el);
    }

    this.overlay = el;
    this.stickZone = el.querySelector('#touch-stick-zone');
    this.stickKnob = el.querySelector('#touch-stick-knob');
    this.throttleTrack = el.querySelector('#touch-throttle-track');
    this.throttleThumb = el.querySelector('#touch-throttle-thumb');
    this.throttleFill = el.querySelector('#touch-throttle-fill');
    this.throttleReadout = el.querySelector('#touch-thr-val');
    this.rudderTrack = el.querySelector('#touch-rudder-track');
    this.rudderThumb = el.querySelector('#touch-rudder-thumb');
    this.brakeBtn = el.querySelector('#touch-btn-brake');
    this.gyroBtn = el.querySelector('#touch-btn-gyro');
    this.fireBtn = el.querySelector('#touch-btn-fire');
    this.gunBtn = el.querySelector('#touch-btn-gun');
    this.targetBtn = el.querySelector('#touch-btn-target');
    this.recenterBtn = el.querySelector('#touch-btn-recenter');
    this.stickTelemetry = el.querySelector('#touch-stick-telemetry');
    this.rudderReadout = el.querySelector('#touch-rudder-val');
  }

  bindEvents() {
    if (!this.overlay) return;

    const onUserActivity = () => this.resetFadeTimer();
    this.overlay.addEventListener('pointerdown', onUserActivity);
    this.overlay.addEventListener('pointermove', onUserActivity);

    // 1. Virtual Stick Pointer Events
    this.stickZone.addEventListener('pointerdown', (e) => this.onStickPointerDown(e));
    this.stickZone.addEventListener('pointermove', (e) => this.onStickPointerMove(e));
    this.stickZone.addEventListener('pointerup', (e) => this.onStickPointerUp(e));
    this.stickZone.addEventListener('pointercancel', (e) => this.onStickPointerUp(e));
    this.stickZone.addEventListener('lostpointercapture', (e) => this.onStickPointerUp(e));

    // 2. Throttle Pointer Events
    this.throttleTrack.addEventListener('pointerdown', (e) => this.onThrottlePointerDown(e));
    this.throttleTrack.addEventListener('pointermove', (e) => this.onThrottlePointerMove(e));
    this.throttleTrack.addEventListener('pointerup', (e) => this.onThrottlePointerUp(e));
    this.throttleTrack.addEventListener('pointercancel', (e) => this.onThrottlePointerUp(e));

    // Throttle preset buttons
    const presetButtons = this.overlay.querySelectorAll('.btn-touch-preset');
    presetButtons.forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.controls?.aircraftControlsDisabled || this.controls?.inputBlocked) return;
        const thr = parseFloat(btn.getAttribute('data-thr') || '0');
        this.setThrottleValue(thr);
        this.triggerHaptic(15);
      });
    });

    // 3. Rudder Pointer Events
    this.rudderTrack.addEventListener('pointerdown', (e) => this.onRudderPointerDown(e));
    this.rudderTrack.addEventListener('pointermove', (e) => this.onRudderPointerMove(e));
    this.rudderTrack.addEventListener('pointerup', (e) => this.onRudderPointerUp(e));
    this.rudderTrack.addEventListener('pointercancel', (e) => this.onRudderPointerUp(e));

    // 4. Brake Button (Hold to Brake)
    const startBraking = (e) => {
      e.preventDefault();
      if (this.controls?.aircraftControlsDisabled || this.controls?.inputBlocked) return;
      this.controls?.onUserInteract?.();
      this.brakeBtn.classList.add('active');
      this.controls.setTouchBrakes(1.0);
      this.triggerHaptic(20);
    };
    const stopBraking = (e) => {
      e.preventDefault();
      this.controls?.onUserInteract?.();
      this.brakeBtn.classList.remove('active');
      this.controls.setTouchBrakes(0.0);
    };

    this.brakeBtn.addEventListener('pointerdown', startBraking);
    this.brakeBtn.addEventListener('pointerup', stopBraking);
    this.brakeBtn.addEventListener('pointercancel', stopBraking);
    this.brakeBtn.addEventListener('pointerleave', stopBraking);

    // 5. Gyroscope Toggle Button & Quick Recenter Floating Button
    this.gyroBtn?.addEventListener('click', () => this.toggleGyro());
    this.fireBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.controls?.onFireMissile?.();
    });
    const startGun = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.controls?.onUserInteract?.();
      this.controls?.setGunTrigger?.(true);
      this.triggerHaptic(18);
    };
    const stopGun = (e) => {
      e.preventDefault();
      this.controls?.setGunTrigger?.(false);
    };
    this.gunBtn?.addEventListener('pointerdown', startGun);
    this.gunBtn?.addEventListener('pointerup', stopGun);
    this.gunBtn?.addEventListener('pointercancel', stopGun);
    this.gunBtn?.addEventListener('pointerleave', stopGun);
    this.targetBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.controls?.onCycleTarget?.();
    });
    this.recenterBtn?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.quickRecenterGyro();
    });
  }

  /** Show only the weapon controls the active aircraft can actually use. */
  setCombatVisible(visible, capabilities = {}) {
    const show = Boolean(visible);
    const hasMissiles = capabilities.hasMissiles !== false;
    const hasGuns = capabilities.hasGuns !== false;
    let layoutChanged = false;
    if (this.fireBtn) {
      const useBomb = !hasMissiles && capabilities.hasBomb === true;
      const key = useBomb ? 'weapons.bomb.drop' : 'weapons.fire';
      const nextHidden = !show || (!hasMissiles && !useBomb);
      if (this.fireBtn.hidden !== nextHidden) {
        this.fireBtn.hidden = nextHidden;
        layoutChanged = true;
      }
      if (this.fireBtn.dataset.i18n !== key) {
        this.fireBtn.dataset.i18n = key;
        this.fireBtn.dataset.i18nTitle = `${key}.tip`;
        this.fireBtn.textContent = t(key);
        this.fireBtn.title = t(`${key}.tip`);
        layoutChanged = true;
      }
    }
    if (this.gunBtn) {
      const nextHidden = !show || !hasGuns;
      if (this.gunBtn.hidden !== nextHidden) {
        this.gunBtn.hidden = nextHidden;
        layoutChanged = true;
      }
    }
    if (this.targetBtn) {
      const nextHidden = !show || !hasMissiles;
      if (this.targetBtn.hidden !== nextHidden) {
        this.targetBtn.hidden = nextHidden;
        layoutChanged = true;
      }
    }
    if (!show || !hasGuns) this.controls?.setGunTrigger?.(false);
    if (layoutChanged) this.flightUi?.requestLayout?.();
  }

  quickRecenterGyro() {
    this.recenterGyro();
    this.triggerHaptic([35, 25, 35]);
    if (this.recenterBtn) {
      this.recenterBtn.classList.add('pulse');
      setTimeout(() => this.recenterBtn?.classList.remove('pulse'), 350);
    }
  }

  initGyroSettings() {
    const settings = document.createElement('div');
    settings.id = 'gyro-settings';
    settings.className = 'gyro-settings';
    settings.hidden = true;
    settings.innerHTML = `
      <label for="gyro-orientation" data-i18n="gyro.orientation.label"></label>
      <select id="gyro-orientation" class="btn" aria-describedby="gyro-orientation-status">
        <option value="auto" data-i18n="gyro.orientation.auto"></option>
        <option value="portrait" data-i18n="gyro.orientation.portrait"></option>
        <option value="landscape" data-i18n="gyro.orientation.landscape"></option>
      </select>
      <button type="button" class="btn gyro-recenter" data-i18n="gyro.recenter"></button>
      <p id="gyro-orientation-status" role="status"></p>`;
    this.gyroBtn.after(settings);
    translateDOM(settings);
    this.gyroSettings = settings;
    this.gyroOrientationSelect = settings.querySelector('select');
    this.gyroOrientationSelect.value = this.gyroOrientation;
    this.gyroOrientationStatus = settings.querySelector('[role="status"]');
    this.gyroOrientationSelect.addEventListener('change', () => {
      this.setGyroOrientation(this.gyroOrientationSelect.value);
    });
    settings.querySelector('.gyro-recenter').addEventListener('click', () => {
      if (!this.gyroActive && this.gyroRequested) {
        this.toggleGyro({ userGesture: true });
        return;
      }
      this.recenterGyro();
    });
  }

  saveGyroSettings() {
    saveSimulatorPreferences({
      gyroEnabled: this.gyroRequested,
      gyroOrientation: this.gyroOrientation,
      ...(this.gyroRequested ? { touchControls: true } : {}),
    });
  }

  restoreGyroSettings({ userGesture = false } = {}) {
    if (!this.gyroRequested) return;
    this.enable();
    if (this.gyroSettings) this.gyroSettings.hidden = false;
    if (this.gyroActive && !this.gyroPending) return;
    const orientation = window.DeviceOrientationEvent;
    if (window.isSecureContext === false || !orientation) {
      this.setGyroLabel('gyro.resume');
      this.setGyroOrientationStatus(window.isSecureContext === false ? 'gyro.insecure' : 'gyro.unsupported');
      return;
    }
    if (typeof orientation.requestPermission === 'function') {
      if (!userGesture) {
        // iOS requires a new user gesture. Restore the preference without prompting.
        this.setGyroLabel('gyro.resume');
        this.setGyroOrientationStatus('gyro.resume.help');
        return;
      }
      return this.toggleGyro({ userGesture: true });
    }
    this.gyroRestoring = true;
    this.setGyroLabel('gyro.checking');
    this.enableGyro();
  }

  setGyroOrientationStatus(key) {
    bindText(this.gyroOrientationStatus, () => t(key));
  }

  recenterGyro() {
    if (!this.gyroActive) return;
    this.gyroCalibration = null;
    this.gyroNormPitch = 0;
    this.gyroNormRoll = 0;
    this.collectiveYawNorm = 0;
    this.gyroScreen = readGyroScreen(window);
    this.gyroReadyAt = performance.now() + 600;
    this.updateControlOutput();
    this.syncStickKnobPosition();
    this.setGyroOrientationStatus('gyro.orientation.centering');
  }

  releaseGyroLock() {
    ++this.gyroLockAttempt;
    if (this.gyroOwnsLock) {
      try { window.screen?.orientation?.unlock?.(); } catch { /* Browser may have released it already. */ }
    }
    this.gyroOwnsLock = false;
  }

  async setGyroOrientation(mode) {
    if (!['auto', 'portrait', 'landscape'].includes(mode)) return;
    this.gyroOrientation = mode;
    this.saveGyroSettings();
    this.gyroLockUnavailable = false;
    this.releaseGyroLock();
    this.recenterGyro();
    if (mode === 'auto' || !this.gyroActive) return;
    const attempt = this.gyroLockAttempt;
    // Serialize requests so a slow old lock cannot override a newer selection.
    this.gyroLockQueue = (this.gyroLockQueue ?? Promise.resolve()).then(async () => {
      if (attempt !== this.gyroLockAttempt || !this.gyroActive) return;
      const orientation = window.screen?.orientation;
      try {
        if (typeof orientation?.lock !== 'function') throw new Error('Unavailable');
        await orientation.lock(mode);
        if (attempt !== this.gyroLockAttempt || !this.gyroActive) {
          orientation.unlock?.();
          return;
        }
        this.gyroOwnsLock = true;
        this.recenterGyro();
      } catch {
        if (attempt === this.gyroLockAttempt && this.gyroActive) {
          this.gyroLockUnavailable = true;
          this.setGyroOrientationStatus('gyro.orientation.lock.unavailable');
        }
      }
    });
    await this.gyroLockQueue;
  }

  /* ---------------- Virtual Stick Handling ---------------- */
  updateStickGeometry() {
    const rect = this.stickZone.getBoundingClientRect();
    this.stickCenterX = rect.left + rect.width * 0.5;
    this.stickCenterY = rect.top + rect.height * 0.5;
    // Keep the entire knob inside the zone, including its border, after resize.
    const knobSize = Math.max(this.stickKnob.offsetWidth, this.stickKnob.offsetHeight);
    this.stickRadius = Math.max(1, (Math.min(rect.width, rect.height) - knobSize) * 0.5 - 2);
  }

  onStickPointerDown(e) {
    if (this.controls?.aircraftControlsDisabled || this.controls?.inputBlocked || this.stickActive) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (this.controls.onUserInteract) this.controls.onUserInteract();
    this.stickActive = true;
    this.stickPointerId = e.pointerId;
    this.stickZone.setPointerCapture(e.pointerId);

    this.updateStickGeometry();
    // Start each gesture at neutral even when the thumb lands off centre.
    this.stickGrabOffsetX = e.clientX - this.stickCenterX;
    this.stickGrabOffsetY = e.clientY - this.stickCenterY;

    this.updateStickPosition(e.clientX, e.clientY);
  }

  onStickPointerMove(e) {
    if (!this.stickActive || e.pointerId !== this.stickPointerId) return;
    this.updateStickPosition(e.clientX, e.clientY);
  }

  onStickPointerUp(e) {
    if (!this.stickActive || e.pointerId !== this.stickPointerId) return;
    this.controls?.onUserInteract?.();
    this.stickActive = false;
    this.stickPointerId = null;

    // Smooth spring back to center
    this.stickCurrentX = 0;
    this.stickCurrentY = 0;
    this.stickNormPitch = 0;
    this.stickNormRoll = 0;

    this.updateControlOutput();
    this.syncStickKnobPosition();
  }

  updateStickPosition(clientX, clientY) {
    let dx = clientX - this.stickCenterX - this.stickGrabOffsetX;
    let dy = clientY - this.stickCenterY - this.stickGrabOffsetY;

    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > this.stickRadius) {
      const angle = Math.atan2(dy, dx);
      dx = Math.cos(angle) * this.stickRadius;
      dy = Math.sin(angle) * this.stickRadius;
    }

    this.stickCurrentX = dx;
    this.stickCurrentY = dy;

    if (this.stickKnob) {
      this.stickKnob.style.transform = `translate(${dx}px, ${dy}px)`;
    }

    // Aviation Standard Yoke Deflection:
    // Pull stick down (dy > 0) -> Nose UP (Elevator > 0, climb)
    // Push stick up (dy < 0) -> Nose DOWN (Elevator < 0, dive)
    // Push stick right (dx > 0) -> Bank RIGHT (Aileron > 0)
    // Push stick left (dx < 0) -> Bank LEFT (Aileron < 0)
    this.stickNormPitch = dy / this.stickRadius;
    this.stickNormRoll = dx / this.stickRadius;

    this.updateControlOutput();
  }

  updateControlOutput() {
    let rawPitch = 0;
    let rawRoll = 0;

    if (this.gyroActive && this.gyroCalibration) {
      rawPitch += this.gyroNormPitch || 0;
      rawRoll += this.gyroNormRoll || 0;
    }

    if (this.stickActive) {
      rawPitch += this.stickNormPitch || 0;
      rawRoll += this.stickNormRoll || 0;
    }

    const magnitude = Math.hypot(rawPitch, rawRoll);
    if (magnitude > 1) {
      rawPitch /= magnitude;
      rawRoll /= magnitude;
    }

    const [pitch, roll] = shapeTouchStick(rawPitch, rawRoll);
    if (this.controls?.setTouchStick) {
      this.controls.setTouchStick(pitch, roll);
    }
    this.updateStickTelemetry(pitch, roll);
  }

  syncStickKnobPosition() {
    if (!this.stickKnob) return;
    if (this.stickActive) {
      this.stickKnob.style.transform = `translate(${this.stickCurrentX}px, ${this.stickCurrentY}px)`;
    } else if (this.gyroActive && this.gyroCalibration) {
      this.updateStickGeometry();
      const magnitude = Math.max(1, Math.hypot(this.gyroNormRoll || 0, this.gyroNormPitch || 0));
      const gx = (this.gyroNormRoll || 0) / magnitude * this.stickRadius;
      const gy = (this.gyroNormPitch || 0) / magnitude * this.stickRadius;
      this.stickKnob.style.transform = `translate(${gx}px, ${gy}px)`;
    } else {
      this.stickKnob.style.transform = 'translate(0px, 0px)';
    }
  }

  updateStickTelemetry(pitch, roll) {
    if (this.stickTelemetry) {
      const pDeg = Math.round(pitch * 25);
      const rDeg = Math.round(roll * 30);
      this.stickTelemetry.textContent = `P: ${pDeg > 0 ? '+' : ''}${pDeg}° | R: ${rDeg > 0 ? '+' : ''}${rDeg}°`;
    }
  }

  /* ---------------- Throttle Quadrant Handling ---------------- */
  onThrottlePointerDown(e) {
    if (this.controls?.aircraftControlsDisabled || this.controls?.inputBlocked) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (this.controls.onUserInteract) this.controls.onUserInteract();
    this.throttleActive = true;
    this.throttlePointerId = e.pointerId;
    this.throttleOriginX = e.clientX;
    this.throttleTrack.setPointerCapture(e.pointerId);
    this.updateThrottleFromPointer(e.clientY, e.clientX);
  }

  onThrottlePointerMove(e) {
    if (!this.throttleActive || e.pointerId !== this.throttlePointerId) return;
    this.updateThrottleFromPointer(e.clientY, e.clientX);
  }

  onThrottlePointerUp(e) {
    if (!this.throttleActive || e.pointerId !== this.throttlePointerId) return;
    this.controls?.onUserInteract?.();
    this.throttleActive = false;
    this.throttlePointerId = null;
    if (this.helicopterMode) {
      // Anti-torque pedal springs back to neutral when thumb lifts; collective stays put
      this.collectiveYawNorm = 0;
      this.syncCollectiveYawVisual(0);
      this.controls?.setTouchRudder?.(0);
      this.setThrottleValue(this.controls?.throttle ?? 0);
    }
  }

  updateThrottleFromPointer(clientY, clientX = this.throttleOriginX) {
    const rect = this.throttleTrack.getBoundingClientRect();
    const relativeY = clientY - rect.top;
    // Top of track = 1.0 (TOGA / MAX COLL), bottom = 0.0 (IDLE / FLAT)
    const clampedY = Math.max(0, Math.min(rect.height, relativeY));
    const normalized = 1.0 - (clampedY / rect.height);
    if (this.helicopterMode) {
      // Horizontal slide on left collective track controls anti-torque yaw pedals
      const yawNorm = computeHeliCollectiveYaw(clientX - this.throttleOriginX);
      this.collectiveYawNorm = yawNorm;
      this.syncCollectiveYawVisual(yawNorm);
      this.controls?.setTouchRudder?.(yawNorm);
    }
    this.setThrottleValue(normalized);
  }

  syncCollectiveYawVisual(yawNorm) {
    if (!this.throttleThumb?.style) return;
    const offsetPx = Math.round((Number.isFinite(yawNorm) ? yawNorm : 0) * 6);
    this.throttleThumb.style.transform = offsetPx
      ? `translate(calc(-50% + ${offsetPx}px), -50%)`
      : 'translate(-50%, -50%)';
  }

  setThrottleValue(val) {
    const clamped = Math.max(0.0, Math.min(1.0, val));
    this.controls.setTouchThrottle(clamped);

    // Update UI Elements
    const pct = Math.round(clamped * 100);
    if (this.throttleReadout) {
      let label = `${pct}%`;
      if (this.helicopterMode) {
        if (pct >= 98) label = 'MAX 100%';
        else if (Math.abs(clamped - this.hoverRefNorm) <= 0.04) label = `HVR ${pct}%`;
        else if (pct <= 2) label = 'FLAT';
        if (Math.abs(this.collectiveYawNorm) > 0) {
          const yawPct = Math.round(Math.abs(this.collectiveYawNorm) * 100);
          label = `${label} · ${this.collectiveYawNorm < 0 ? 'L' : 'R'}${yawPct}%`;
        }
      } else {
        if (pct >= 98) label = 'TOGA 100%';
        else if (pct >= 82 && pct <= 88) label = 'CLB 85%';
        else if (pct <= 2) label = 'IDLE';
      }
      this.throttleReadout.textContent = label;
    }

    if (this.throttleFill) {
      this.throttleFill.style.height = `${pct}%`;
    }
    if (this.throttleThumb) {
      // 0% throttle is bottom (100% top offset), 100% throttle is top (0% top offset)
      this.throttleThumb.style.top = `${(1.0 - clamped) * 100}%`;
    }
  }

  setHoverReferenceMark(norm) {
    if (!Number.isFinite(norm)) return;
    this.hoverRefNorm = Math.max(0, Math.min(1, norm));
    if (this.hoverRefLine) {
      this.hoverRefLine.style.top = `${(1 - this.hoverRefNorm) * 100}%`;
    }
  }

  setHelicopterMode(enabled, callbacks = {}) {
    this.helicopterMode = Boolean(enabled);
    this.heliCallbacks = callbacks || {};
    if (!this.overlay) return;

    const headerLabel = this.overlay.querySelector('.touch-throttle-card .touch-label');
    if (headerLabel) {
      headerLabel.textContent = this.helicopterMode ? 'COLL + YAW' : 'THROTTLE';
    }
    const stickLabel = this.overlay.querySelector('.touch-stick-card .touch-label');
    if (stickLabel) {
      stickLabel.textContent = this.helicopterMode ? 'CYCLIC' : 'FLIGHT YOKE';
    }
    if (this.brakeBtn) {
      this.brakeBtn.hidden = this.helicopterMode;
      this.brakeBtn.style.display = this.helicopterMode ? 'none' : '';
    }
    const presetLabels = this.helicopterMode
      ? [['1.0', 'MAX'], ['0.85', 'CLB'], ['0.55', 'HVR'], ['0.0', 'FLAT']]
      : [['1.0', 'TOGA'], ['0.85', 'CLB'], ['0.55', 'APP'], ['0.0', 'IDLE']];
    for (const [val, txt] of presetLabels) {
      const btn = this.overlay.querySelector(`.btn-touch-preset[data-thr="${val}"]`);
      if (btn) btn.textContent = txt;
    }

    if (this.throttleTrack && !this.hoverRefLine) {
      const line = document.createElement('div');
      line.className = 'throttle-detent detent-hover';
      line.style.cssText = 'top:48%;height:2px;background:#38bdf8;box-shadow:0 0 6px #38bdf8;opacity:0.9;pointer-events:none;';
      this.throttleTrack.appendChild(line);
      this.hoverRefLine = line;
    }
    if (this.hoverRefLine) {
      this.hoverRefLine.style.display = this.helicopterMode ? '' : 'none';
    }

    if (!this.heliActionBar) {
      const bar = document.createElement('div');
      bar.className = 'touch-heli-actions';
      bar.innerHTML = `
        <button type="button" class="btn-touch-heli" data-heli-action="trim" title="Tap: set force trim, Hold: clear">TRIM</button>
        <button type="button" class="btn-touch-heli active" data-heli-action="sas">SAS</button>
        <button type="button" class="btn-touch-heli active" data-heli-action="yaw">YAW-A</button>
        <button type="button" class="btn-touch-heli active" data-heli-action="rot">ROT</button>
      `;
      let trimHold = null;
      const cancelTrimHold = () => {
        if (trimHold) {
          clearTimeout(trimHold);
          trimHold = null;
        }
      };
      const trimBtn = bar.querySelector('[data-heli-action="trim"]');
      trimBtn?.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        cancelTrimHold();
        trimHold = setTimeout(() => {
          trimHold = null;
          this.heliCallbacks.onClearTrim?.();
        }, 450);
      });
      trimBtn?.addEventListener('pointerup', (e) => {
        e.stopPropagation();
        if (trimHold) {
          clearTimeout(trimHold);
          trimHold = null;
          this.heliCallbacks.onCaptureTrim?.();
        }
      });
      trimBtn?.addEventListener('pointercancel', cancelTrimHold);
      trimBtn?.addEventListener('pointerleave', cancelTrimHold);
      bar.querySelector('[data-heli-action="sas"]')?.addEventListener('click', (e) => {
        const on = this.heliCallbacks.onToggleSas?.();
        e.currentTarget.classList.toggle('active', Boolean(on));
      });
      bar.querySelector('[data-heli-action="yaw"]')?.addEventListener('click', (e) => {
        const on = this.heliCallbacks.onToggleYawAssist?.();
        e.currentTarget.classList.toggle('active', Boolean(on));
      });
      bar.querySelector('[data-heli-action="rot"]')?.addEventListener('click', (e) => {
        const on = this.heliCallbacks.onToggleEngine?.();
        e.currentTarget.classList.toggle('active', Boolean(on));
      });
      // Mount inside the right quadrant flex stack so helicopter toggles never
      // overlap the virtual stick, gyro, recenter, or weapon buttons.
      const rightQuad = this.overlay.querySelector?.('.touch-quadrant.touch-right');
      if (rightQuad) rightQuad.insertBefore(bar, rightQuad.firstChild);
      else this.overlay.appendChild(bar);
      this.heliActionBar = bar;
    }
    if (this.helicopterMode && this.heliActionBar) {
      const state = this.heliCallbacks.getState?.() ?? this.heliCallbacks.initialState;
      if (state) {
        this.heliActionBar.querySelector('[data-heli-action="sas"]')?.classList.toggle('active', Boolean(state.sasEnabled));
        this.heliActionBar.querySelector('[data-heli-action="yaw"]')?.classList.toggle('active', Boolean(state.yawAssist));
        this.heliActionBar.querySelector('[data-heli-action="rot"]')?.classList.toggle('active', Boolean(state.engineOn));
      }
    }
    this.heliActionBar.style.display = this.helicopterMode ? 'flex' : 'none';
  }

  /* ---------------- Rudder Bar Handling ---------------- */
  onRudderPointerDown(e) {
    if (this.controls?.aircraftControlsDisabled || this.controls?.inputBlocked) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (this.controls.onUserInteract) this.controls.onUserInteract();
    this.rudderActive = true;
    this.rudderPointerId = e.pointerId;
    this.rudderTrack.setPointerCapture(e.pointerId);

    const rect = this.rudderTrack.getBoundingClientRect();
    this.rudderCenterX = rect.left + rect.width * 0.5;
    this.rudderMaxDeflection = (rect.width * 0.5) - 16;
    this.updateRudderFromPointer(e.clientX);
  }

  onRudderPointerMove(e) {
    if (!this.rudderActive || e.pointerId !== this.rudderPointerId) return;
    this.updateRudderFromPointer(e.clientX);
  }

  onRudderPointerUp(e) {
    if (!this.rudderActive || e.pointerId !== this.rudderPointerId) return;
    this.controls?.onUserInteract?.();
    this.rudderActive = false;
    this.rudderPointerId = null;

    // Auto-center rudder
    if (this.rudderThumb) {
      this.rudderThumb.style.transform = `translateX(0px)`;
    }
    this.controls.setTouchRudder(0.0);
    if (this.rudderReadout) this.rudderReadout.textContent = '0°';
  }

  updateRudderFromPointer(clientX) {
    let dx = clientX - this.rudderCenterX;
    dx = Math.max(-this.rudderMaxDeflection, Math.min(this.rudderMaxDeflection, dx));

    if (this.rudderThumb) {
      this.rudderThumb.style.transform = `translateX(${dx}px)`;
    }

    const normRudder = dx / this.rudderMaxDeflection;
    this.controls.setTouchRudder(normRudder);

    if (this.rudderReadout) {
      const deg = Math.round(normRudder * 30);
      this.rudderReadout.textContent = `${deg > 0 ? '+' : ''}${deg}°`;
    }
  }

  /* ---------------- Gyroscope / Tilt Flight Mode ---------------- */
  async toggleGyro({ userGesture = true } = {}) {
    if (this.gyroActive || (this.gyroRequested && this.label === 'gyro.on' && !this.gyroPending)) {
      this.disableGyro();
      return;
    }

    if (this.gyroPending) return;
    this.gyroRestoring = false;
    const attempt = ++this.gyroAttempt;
    this.gyroPending = true;
    this.gyroHelp?.close();
    this.setGyroLabel('gyro.checking');
    try {
      if (window.isSecureContext === false) {
        this.failGyro('gyro.insecure');
        return;
      }
      const orientation = window.DeviceOrientationEvent;
      if (!orientation) {
        this.failGyro('gyro.unsupported');
        return;
      }
      // Keep permission requests in the original click gesture (especially iOS).
      if (typeof orientation.requestPermission === 'function') {
        const response = await orientation.requestPermission();
        if (attempt !== this.gyroAttempt) return;
        if (response !== 'granted') {
          this.failGyro('gyro.denied');
          return;
        }
      }
      if (attempt !== this.gyroAttempt) return;
      this.enableGyro();
    } catch {
      if (attempt === this.gyroAttempt) this.failGyro('gyro.error');
    }
  }

  syncGyroUI() {
    const active = Boolean(this.gyroActive || (this.gyroRequested && this.label !== 'gyro.off'));
    if (this.gyroBtn) {
      this.gyroBtn.classList.toggle('active', active);
      this.gyroBtn.classList.toggle('gyro-standby', active && !this.gyroActive);
      this.gyroBtn.setAttribute('aria-pressed', String(active));
      const key = this.label || (active ? 'gyro.on' : 'gyro.off');
      bindText(this.gyroBtn, () => t(key));
    }
    if (this.gyroSettings) {
      if (!this.gyroRequested || this.label === 'gyro.off') {
        this.gyroSettings.hidden = true;
      } else if (this.gyroActive || this.gyroPending || this.label === 'gyro.resume' || this.label === 'gyro.checking') {
        this.gyroSettings.hidden = false;
      }
      if (this.gyroOrientationSelect) {
        this.gyroOrientationSelect.value = this.gyroOrientation;
      }
    }
    if (this.recenterBtn) {
      this.recenterBtn.hidden = !this.gyroActive;
    }
    this.onOptionsChange?.();
    this.flightUi?.requestLayout?.();
  }

  setGyroLabel(key) {
    this.label = key;
    this.syncGyroUI();
  }

  failGyro(reason) {
    const restoring = this.gyroRestoring;
    this.disableGyro({ remember: false });
    if (restoring) {
      // A blocked sensor on reload should not reopen a modal on every visit.
      this.gyroSettings.hidden = false;
      this.setGyroLabel('gyro.resume');
      this.setGyroOrientationStatus(reason);
    } else {
      this.showGyroHelp(reason);
    }
  }

  showGyroHelp(reason) {
    if (!this.gyroHelp) {
      const dialog = document.createElement('dialog');
      dialog.className = 'gyro-help';
      dialog.setAttribute('aria-labelledby', 'gyro-help-title');
      dialog.innerHTML = `
        <h2 id="gyro-help-title" data-i18n="gyro.help.title"></h2>
        <p class="gyro-help-reason" role="status"></p>
        <label for="gyro-browser" data-i18n="gyro.browser.label"></label>
        <select id="gyro-browser">
          <option value="brave">Android Brave</option>
          <option value="chrome">Android Chrome</option>
          <option value="ios">iPhone / iPad</option>
          <option value="other" data-i18n="gyro.browser.other"></option>
        </select>
        <p class="gyro-help-guide"></p>
        <p data-i18n="gyro.help.note"></p>
        <div class="gyro-help-actions">
          <button type="button" class="gyro-retry" data-i18n="gyro.retry"></button>
          <button type="button" class="gyro-close" data-i18n="gyro.touch"></button>
        </div>`;
      document.body.appendChild(dialog);
      translateDOM(dialog);
      this.gyroHelp = dialog;
      const selector = dialog.querySelector('select');
      selector.value = this.gyroBrowser;
      let manuallySelected = false;
      const updateGuide = () => {
        this.gyroBrowser = selector.value;
        bindText(dialog.querySelector('.gyro-help-guide'), () => t(`gyro.guide.${this.gyroBrowser}`));
      };
      selector.addEventListener('change', () => {
        manuallySelected = true;
        updateGuide();
      });
      dialog.querySelector('.gyro-retry').addEventListener('click', () => this.toggleGyro());
      dialog.querySelector('.gyro-close').addEventListener('click', () => {
        this.gyroRequested = false;
        this.saveGyroSettings();
        dialog.close();
      });
      // Brave deliberately resembles Chrome; detect it when possible, allow correction.
      detectGyroBrowser(navigator).then(browser => {
        if (manuallySelected) return;
        selector.value = browser;
        updateGuide();
      });
      updateGuide();
    }
    bindText(this.gyroHelp.querySelector('.gyro-help-reason'), () => t(reason));
    this.gyroHelp.showModal();
  }

  enableGyro() {
    this.gyroRequested = true;
    this.saveGyroSettings();
    this.gyroActive = true;
    this.gyroPending = true;
    this.syncGyroUI();
    window.screen?.orientation?.addEventListener('change', this.onGyroScreenChange);
    window.addEventListener('orientationchange', this.onGyroScreenChange);
    this.recenterGyro();
    if (this.gyroOrientation !== 'auto') this.setGyroOrientation(this.gyroOrientation);
    window.addEventListener('deviceorientation', this.handleOrientation);
    // API presence and permission do not prove that the browser delivers readings.
    window.clearTimeout(this.gyroTimer);
    this.gyroTimer = window.setTimeout(() => {
      if (this.gyroPending) this.failGyro('gyro.no.readings');
    }, 4000);
    this.triggerHaptic([30, 50, 30]);
  }

  disableGyro({ remember = true } = {}) {
    if (remember) {
      this.gyroRequested = false;
      this.saveGyroSettings();
    }
    this.gyroRestoring = false;
    ++this.gyroAttempt;
    this.gyroActive = false;
    this.gyroPending = false;
    window.clearTimeout(this.gyroTimer);
    window.removeEventListener('deviceorientation', this.handleOrientation);
    window.screen?.orientation?.removeEventListener('change', this.onGyroScreenChange);
    window.removeEventListener('orientationchange', this.onGyroScreenChange);
    this.releaseGyroLock();
    this.gyroCalibration = null;
    this.gyroNormPitch = 0;
    this.gyroNormRoll = 0;
    this.collectiveYawNorm = 0;
    this.label = 'gyro.off';
    this.syncGyroUI();
    this.updateControlOutput();
    this.syncStickKnobPosition();
  }

  handleOrientation(e) {
    if (!this.gyroActive || !Number.isFinite(e.beta) || !Number.isFinite(e.gamma)) return;
    if (this.gyroPending) {
      this.gyroRestoring = false;
      this.gyroPending = false;
      window.clearTimeout(this.gyroTimer);
      this.setGyroLabel('gyro.on');
    }
    if (this.controls?.aircraftControlsDisabled || this.controls?.inputBlocked) return;

    const screen = readGyroScreen(window);
    if (screen.angle !== this.gyroScreen?.angle || screen.type !== this.gyroScreen?.type) {
      this.recenterGyro();
    }
    if (this.gyroOrientation !== 'auto' && screen.type !== this.gyroOrientation) {
      this.gyroNormPitch = 0;
      this.gyroNormRoll = 0;
      this.updateControlOutput();
      this.syncStickKnobPosition();
      this.gyroCalibration = null;
      this.setGyroOrientationStatus(`gyro.orientation.rotate.${this.gyroOrientation}`);
      return;
    }
    // Ignore transitional readings while the browser and sensors rotate.
    if (performance.now() < this.gyroReadyAt) return;
    const tilt = screenTilt(e.beta, e.gamma, screen.angle);
    if (!this.gyroCalibration) {
      this.gyroCalibration = tilt;
      this.setGyroOrientationStatus(this.gyroLockUnavailable
        ? 'gyro.orientation.lock.unavailable' : 'gyro.orientation.ready');
    }
    this.gyroNormPitch = Math.max(-1, Math.min(1, angleDelta(tilt.pitch, this.gyroCalibration.pitch) / 25));
    this.gyroNormRoll = Math.max(-1, Math.min(1, angleDelta(tilt.roll, this.gyroCalibration.roll) / 30));

    this.updateControlOutput();
    this.syncStickKnobPosition();
  }

  /* ---------------- Sync Throttle Display ---------------- */
  updateUI() {
    if (this.throttleActive) return;
    const currentThr = this.controls.throttle;
    const pct = Math.round(currentThr * 100);
    const topPct = Math.round((1.0 - currentThr) * 1000) / 10;
    if (this._lastThrottlePct === pct && this._lastThrottleTopPct === topPct) return;
    this._lastThrottlePct = pct;
    this._lastThrottleTopPct = topPct;
    if (this.throttleFill) this.throttleFill.style.height = `${pct}%`;
    if (this.throttleThumb) this.throttleThumb.style.top = `${topPct}%`;
    if (this.throttleReadout) this.throttleReadout.textContent = `${pct}%`;
  }

  resetFadeTimer() {
    this.overlay?.classList.remove('touch-faded');
    if (this.fadeTimeout) clearTimeout(this.fadeTimeout);
    this.fadeTimeout = setTimeout(() => {
      if (!this.stickActive && !this.throttleActive && !this.rudderActive) {
        this.overlay?.classList.add('touch-faded');
      }
    }, 1500);
  }

  /* ---------------- Visibility & Toggle ---------------- */
  enable() {
    this.enabled = true;
    if (typeof document !== 'undefined') {
      document.body.classList.add('touch-mode');
    }
    if (this.overlay) {
      this.overlay.style.display = 'flex';
      this.resetFadeTimer();
    }
    const toggleBtn = document.getElementById('btn-touch-toggle');
    if (toggleBtn) {
      toggleBtn.classList.add('active');
    }
    this.flightUi?.requestLayout?.();
  }

  disable() {
    this.enabled = false;
    if (this.fadeTimeout) clearTimeout(this.fadeTimeout);
    if (typeof document !== 'undefined') {
      document.body.classList.remove('touch-mode');
    }
    if (this.overlay) {
      this.overlay.style.display = 'none';
      this.overlay.classList.remove('touch-faded');
    }
    this.disableGyro();
    this.gyroHelp?.close();
    this.controls.setTouchStick(0.0, 0.0);
    this.controls.setTouchRudder(0.0);
    this.controls.setTouchBrakes(0.0);
    const toggleBtn = document.getElementById('btn-touch-toggle');
    if (toggleBtn) {
      toggleBtn.classList.remove('active');
    }
    this.flightUi?.requestLayout?.();
  }

  toggle() {
    if (this.enabled) {
      this.disable();
    } else {
      this.enable();
    }
  }

  triggerHaptic(ms = 15) {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try {
        navigator.vibrate(ms);
      } catch (_) {}
    }
  }
}
