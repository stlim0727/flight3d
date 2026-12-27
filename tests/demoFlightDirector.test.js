import { describe, it } from 'node:test';
import assert from 'node:assert';
import * as THREE from 'three';
import { DemoFlightDirector } from '../src/director/DemoFlightDirector.js';
import { CameraSystem } from '../src/cameras/CameraSystem.js';
import { Aerodynamics } from '../src/physics/Aerodynamics.js';
import { EngineModel } from '../src/physics/EngineModel.js';
import { LandingGear } from '../src/physics/LandingGear.js';

function createMockSimulator(activeAirport = 'lukla') {
  const virtualInputs = {};
  return {
    activeAirport,
    position: new THREE.Vector3(0, 2800, 0),
    linearVelocity: new THREE.Vector3(0, 0, 0),
    angularVelocity: new THREE.Vector3(0, 0, 0),
    telemetry: {
      altitudeFt: 9300,
      radioAltFt: 0,
      iasKnots: 0,
      pitchDeg: -6.71,
      rollDeg: 0,
      headingDeg: 238,
      onGround: true,
      gearState: 1.0,
      isTransit: false
    },
    controls: {
      brakes: 0.0,
      parkingBrake: false,
      aircraftControlsDisabled: false,
      setAircraftControlsDisabled: function(v) { this.aircraftControlsDisabled = Boolean(v); },
      setParkingBrake: function(v) {
        this.parkingBrake = Boolean(v);
        if (this.parkingBrake) this.brakes = 1.0;
      },
      setVirtualInput: (k, v) => {
        // A control law that divides by an unstarted simulation state would fly
        // the demo with NaN surfaces, so every command has to be a real number.
        assert.ok(Number.isFinite(v), `virtual input ${k} is not finite`);
        virtualInputs[k] = v;
      },
      clearVirtualInputs: () => {
        for (const k of Object.keys(virtualInputs)) delete virtualInputs[k];
      },
      getVirtualInput: (k) => virtualInputs[k]
    },
    engines: new EngineModel(),
    gear: new LandingGear(),
    aero: new Aerodynamics(),
    sky: {
      setTimeOfDay: () => {},
      getSunDirection: () => new THREE.Vector3(0, 1, 0)
    },
    water: {
      setSunDirection: () => {}
    },
    cameraSystem: {
      mode: CameraSystem.MODES.COCKPIT,
      onCycleMode: null,
      setMode: function(m) { this.mode = m; },
      cycleMode: function() {
        this.mode = (this.mode + 1) % 7;
        if (this.onCycleMode) this.onCycleMode(this.mode);
        return 'MODE_' + this.mode;
      },
      resetDroneOrbit: () => {},
      lookPitch: 0,
      lookYaw: 0
    },
    setAirport: function(id) { this.activeAirport = id; },
    setPreset: () => {},
    // The lukla opening asks the simulator whether the interior is on screen yet;
    // this mock has no streamed assets, so the cockpit is always available.
    cockpitInteriorStatus: () => 'ready',
    showToast: () => {}
  };
}

describe('DemoFlightDirector (Nepal Lukla & Coastal Autonomous Demos)', () => {
  it('should initialize with Idle stage and Lukla as default demo airport', () => {
    const sim = createMockSimulator('lukla');
    const director = new DemoFlightDirector(sim);

    assert.strictEqual(director.isActive, false);
    assert.strictEqual(director.currentStage, -1);
    assert.strictEqual(director.activeDemoAirport, 'lukla');
  });

  it('should start Lukla demo flight at CLIFF_TAKEOFF when Lukla is active', () => {
    const sim = createMockSimulator('lukla');
    const director = new DemoFlightDirector(sim);

    director.start();
    assert.strictEqual(director.isActive, true);
    assert.strictEqual(sim.controls.aircraftControlsDisabled, true);
    assert.strictEqual(director.activeDemoAirport, 'lukla');
    assert.strictEqual(director.currentStage, DemoFlightDirector.LUKLA_STAGES.CLIFF_TAKEOFF);
    assert.strictEqual(sim.controls.getVirtualInput('throttle'), 1.0);
    assert.strictEqual(sim.controls.getVirtualInput('brakes'), 0.0);
  });

  it('does not infer Lukla takeoff from elapsed time or radio altitude while grounded', () => {
    const sim = createMockSimulator('lukla');
    const director = new DemoFlightDirector(sim);
    director.start('lukla');
    director.stageTimer = 60;
    sim.telemetry.iasKnots = 130;
    sim.telemetry.radioAltFt = 100;
    director.update(0.1);
    assert.strictEqual(director.currentStage, DemoFlightDirector.LUKLA_STAGES.CLIFF_TAKEOFF);
  });

  it('should support Coastal demo flight when coastal airport is explicitly targeted', () => {
    const sim = createMockSimulator('coastal');
    const director = new DemoFlightDirector(sim);

    director.start('coastal');
    assert.strictEqual(director.isActive, true);
    assert.strictEqual(director.activeDemoAirport, 'coastal');
    assert.strictEqual(director.currentStage, DemoFlightDirector.COASTAL_STAGES.PREFLIGHT_ORBIT);
  });

  it('should cleanly stop demo and clear virtual control inputs', () => {
    const sim = createMockSimulator('lukla');
    const director = new DemoFlightDirector(sim);

    director.start('lukla');
    assert.strictEqual(sim.controls.getVirtualInput('throttle'), 1.0);

    director.stop('Test Stop');
    assert.strictEqual(director.isActive, false);
    assert.strictEqual(sim.controls.aircraftControlsDisabled, false);
    assert.strictEqual(sim.controls.getVirtualInput('throttle'), undefined);
    assert.strictEqual(sim.controls.brakes, 0.0);
    assert.strictEqual(sim.gear.brakes, 0.0);
  });

  it('updates the active demo panels with each stage and clears them on handoff', () => {
    const sim = createMockSimulator('coastal');
    const panels = new Map();
    sim.flightUi = {
      setPanels(owner, next) {
        for (const panel of next ?? []) panel.render?.({ closest: () => null, append() {} });
        panels.set(owner, next);
      },
    };
    const director = new DemoFlightDirector(sim);
    director.bannerEl = { style: {} };
    const scenario = director.coastalScenario;
    scenario.flightUi = stage => [{ id: 'test-panel', title: String(stage) }];

    director.start('coastal');
    assert.deepStrictEqual(panels.get('demo'), scenario.flightUi(director.currentStage));
    assert.strictEqual(director.bannerEl.style.display, 'flex');

    const nextStage = DemoFlightDirector.COASTAL_STAGES.TAKEOFF_ROLL;
    director.setStage(nextStage);
    assert.deepStrictEqual(panels.get('demo'), scenario.flightUi(nextStage));

    director.stop();
    assert.strictEqual(panels.get('demo'), undefined);
  });

  it('keeps the demo hour on handoff and retains the snapshot for a new sortie', () => {
    const sim = createMockSimulator('coastal');
    sim.sky.timeOfDay = 12;
    sim.sky.setTimeOfDay = hours => { sim.sky.timeOfDay = hours; };
    sim.water.syncWithAtmosphere = () => {};
    sim.deviceTimeOfDay = true;
    const director = new DemoFlightDirector(sim);

    director.start('coastal');
    sim.sky.setTimeOfDay(6.5); // scripted demo hour
    director.stop();

    assert.strictEqual(sim.sky.timeOfDay, 6.5, 'a manual handoff keeps the current flight sky');
    assert.deepStrictEqual(director.resolvedTime, { hours: 12, device: true });
  });

  it('preserves the first resolved snapshot across a demo restart', () => {
    const sim = createMockSimulator('coastal');
    sim.sky.timeOfDay = 12;
    sim.sky.setTimeOfDay = hours => { sim.sky.timeOfDay = hours; };
    sim.water.syncWithAtmosphere = () => {};
    sim.deviceTimeOfDay = true;
    const director = new DemoFlightDirector(sim);

    director.start('coastal');
    sim.sky.setTimeOfDay(17.6);
    director.start('coastal');

    assert.deepStrictEqual(director.resolvedTime, { hours: 12, device: true });
  });

  it('should engage and retain parking brake when stop is called with keepParkingBrake=true', () => {
    const sim = createMockSimulator('lukla');
    const director = new DemoFlightDirector(sim);

    director.start('lukla');
    director.stop('Runway rollout complete', true);

    assert.strictEqual(director.isActive, false);
    assert.strictEqual(sim.controls.parkingBrake, true);
    assert.strictEqual(sim.controls.brakes, 1.0);
    assert.strictEqual(sim.gear.brakes, 1.0);
  });

  it('should require confirmation before starting demo with P shortcut and allow cancel or confirm', () => {
    const originalWindow = globalThis.window;
    const originalDocument = globalThis.document;
    const windowListeners = {};
    const elements = {};
    const getEl = id => {
      if (!elements[id]) {
        elements[id] = {
          hidden: true,
          style: {},
          classList: {
            add: (cls) => { elements[id][cls] = true; },
            remove: (cls) => { delete elements[id][cls]; },
          },
          listeners: {},
          addEventListener(type, fn) { this.listeners[type] = fn; },
          click() { this.listeners['click']?.(); },
          focus() {},
          querySelector: () => null,
        };
      }
      return elements[id];
    };
    try {
      globalThis.window = {
        addEventListener: (type, fn) => { windowListeners[type] = fn; }
      };
      globalThis.document = {
        getElementById: (id) => getEl(id)
      };

      const sim = createMockSimulator('lukla');
      const director = new DemoFlightDirector(sim);
      director.initUI();

      assert.strictEqual(typeof windowListeners['keydown'], 'function');

      // Pressing 'p' opens confirmation dialog instead of starting immediately
      windowListeners['keydown']({
        key: 'p',
        target: { matches: () => false },
        preventDefault() {},
        stopPropagation() {},
      });
      assert.strictEqual(director.isRestartConfirmOpen, true);
      assert.strictEqual(director.isActive, false);
      assert.strictEqual(getEl('demo-restart-dialog').hidden, false);
      assert.strictEqual(getEl('demo-restart-dialog').visible, true);

      // Pressing Escape cancels confirmation without starting demo
      windowListeners['keydown']({
        key: 'Escape',
        target: { matches: () => false },
        preventDefault() {},
        stopPropagation() {},
      });
      assert.strictEqual(director.isRestartConfirmOpen, false);
      assert.strictEqual(director.isActive, false);
      assert.strictEqual(getEl('demo-restart-dialog').hidden, true);

      // Pressing 'p' and then pressing 'p' again confirms and starts demo
      windowListeners['keydown']({
        key: 'p',
        target: { matches: () => false },
        preventDefault() {},
        stopPropagation() {},
      });
      assert.strictEqual(director.isRestartConfirmOpen, true);
      windowListeners['keydown']({
        key: 'p',
        target: { matches: () => false },
        preventDefault() {},
        stopPropagation() {},
      });
      assert.strictEqual(director.isRestartConfirmOpen, false);
      assert.strictEqual(director.isActive, true);

      // Pressing Escape while demo is active stops demo
      windowListeners['keydown']({
        key: 'Escape',
        target: { matches: () => false },
        preventDefault() {},
        stopPropagation() {},
      });
      assert.strictEqual(director.isActive, false);

      // Pressing 'P' and confirming via Enter starts demo
      windowListeners['keydown']({
        key: 'P',
        target: { matches: () => false },
        preventDefault() {},
        stopPropagation() {},
      });
      assert.strictEqual(director.isRestartConfirmOpen, true);
      windowListeners['keydown']({
        key: 'Enter',
        target: { matches: () => false },
        preventDefault() {},
        stopPropagation() {},
      });
      assert.strictEqual(director.isRestartConfirmOpen, false);
      assert.strictEqual(director.isActive, true);

      // Stopping demo closes any open confirmation
      director.stop();
      assert.strictEqual(director.isActive, false);

      // Clicking cancel button cancels confirmation
      director.requestRestart();
      assert.strictEqual(director.isRestartConfirmOpen, true);
      getEl('btn-demo-restart-cancel').click();
      assert.strictEqual(director.isRestartConfirmOpen, false);
      assert.strictEqual(director.isActive, false);

      // Clicking confirm button starts demo
      director.requestRestart();
      assert.strictEqual(director.isRestartConfirmOpen, true);
      getEl('btn-demo-restart-confirm').click();
      assert.strictEqual(director.isRestartConfirmOpen, false);
      assert.strictEqual(director.isActive, true);
    } finally {
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
      if (originalDocument === undefined) delete globalThis.document;
      else globalThis.document = originalDocument;
    }
  });

  it('should allow user to cycle camera during ROTATION_CLIMB without mid-stage cut reverting user choice', () => {
    const sim = createMockSimulator('coastal');
    const director = new DemoFlightDirector(sim);

    director.start('coastal');
    director.setStage(DemoFlightDirector.COASTAL_STAGES.ROTATION_CLIMB);
    sim.cameraSystem.mode = CameraSystem.MODES.COCKPIT;

    // Simulate flight progressing past 6.0s (the mid-stage cut time)
    director.stageTimer = 7.0;

    // User cycles camera to WING (2)
    sim.cameraSystem.cycleMode();
    sim.cameraSystem.cycleMode();
    assert.strictEqual(sim.cameraSystem.mode, CameraSystem.MODES.WING);
    assert.strictEqual(director.userCameraOverridden, true);

    // Multi-frame update should NOT revert camera mode to CHASE
    for (let i = 0; i < 10; i++) {
      director.update(0.016);
    }
    assert.strictEqual(sim.cameraSystem.mode, CameraSystem.MODES.WING, 'Camera mode must remain WING and not be forced to CHASE');
  });

  it('should perform scheduled mid-stage camera cut once when user has not changed camera', () => {
    const sim = createMockSimulator('coastal');
    const director = new DemoFlightDirector(sim);

    director.start('coastal');
    sim.telemetry.altitudeFt = 150;
    director.setStage(DemoFlightDirector.COASTAL_STAGES.ROTATION_CLIMB);
    sim.cameraSystem.mode = CameraSystem.MODES.COCKPIT;

    // Before 6.0s, mode remains COCKPIT
    director.stageTimer = 5.0;
    director.update(0.1);
    assert.strictEqual(sim.cameraSystem.mode, CameraSystem.MODES.COCKPIT);

    // Reaching 6.0s triggers scheduled one-shot cut to CHASE
    director.stageTimer = 6.1;
    director.update(0.1);
    assert.strictEqual(sim.cameraSystem.mode, CameraSystem.MODES.CHASE);

    // Subsequent updates do not re-run cut
    director.stageTimer = 8.0;
    director.update(0.1);
    assert.strictEqual(sim.cameraSystem.mode, CameraSystem.MODES.CHASE);

    // User can now change camera at 8.0s and it sticks
    sim.cameraSystem.cycleMode(); // to WING
    assert.strictEqual(sim.cameraSystem.mode, CameraSystem.MODES.WING);
    director.update(0.1);
    assert.strictEqual(sim.cameraSystem.mode, CameraSystem.MODES.WING);
  });

  it('should allow user to cycle camera in Lukla demo flight without being overridden in cliff takeoff or climb', () => {
    const sim = createMockSimulator('lukla');
    const director = new DemoFlightDirector(sim);

    director.start('lukla');
    assert.strictEqual(director.currentStage, DemoFlightDirector.LUKLA_STAGES.CLIFF_TAKEOFF);

    // Advance past 4.5s
    director.stageTimer = 5.0;

    // User cycles camera to FLYBY (4)
    sim.cameraSystem.mode = CameraSystem.MODES.FLYBY;
    director.onUserCameraChange();

    for (let i = 0; i < 5; i++) {
      director.update(0.016);
    }
    assert.strictEqual(sim.cameraSystem.mode, CameraSystem.MODES.FLYBY, 'Camera mode must stay FLYBY during cliff takeoff');
  });

  it('keeps a manually cycled view when the next demo stage begins', () => {
    const sim = createMockSimulator('coastal');
    const director = new DemoFlightDirector(sim);

    director.start('coastal');
    director.setStage(DemoFlightDirector.COASTAL_STAGES.ROTATION_CLIMB);

    sim.cameraSystem = new CameraSystem(new THREE.PerspectiveCamera(), null);
    sim.cameraSystem.setMode(CameraSystem.MODES.COCKPIT);
    // User overrides camera in rotation climb
    sim.cameraSystem.cycleMode();
    director.onUserCameraChange();
    assert.strictEqual(director.userCameraOverridden, true);

    // Transition to next stage (COASTAL_BANK)
    director.setStage(DemoFlightDirector.COASTAL_STAGES.COASTAL_BANK);
    assert.strictEqual(director.userCameraOverridden, false, 'userCameraOverridden should be reset on entering new stage');
    assert.strictEqual(sim.cameraSystem.mode, CameraSystem.MODES.HUD, 'Should preserve the manually selected HUD view');
  });
});


for (const airport of ['coastal', 'lukla']) {
  it(`preserves user time through camera changes, stages and demo restart (${airport})`, () => {
    const sim = createMockSimulator(airport);
    sim.sky.setTimeOfDay = function(hours) { this.timeOfDay = hours; };
    const director = new DemoFlightDirector(sim);
    director.start();
    assert.strictEqual(sim.sky.timeOfDay, airport === 'coastal' ? 6.5 : 8.5);
    director.onUserTimeOfDayChange();
    sim.sky.setTimeOfDay(22.5);
    sim.cameraSystem.cycleMode();
    const stages = airport === 'coastal'
      ? [DemoFlightDirector.COASTAL_STAGES.TAKEOFF_ROLL,
         DemoFlightDirector.COASTAL_STAGES.COASTAL_BANK,
         DemoFlightDirector.COASTAL_STAGES.FINAL_APPROACH]
      : [DemoFlightDirector.LUKLA_STAGES.HIMALAYAN_CRUISE,
         DemoFlightDirector.LUKLA_STAGES.CANYON_APPROACH];
    for (const stage of stages) {
      director.setStage(stage);
      // Coastal lighting also advances every frame; Lukla sets time on entry.
      if (airport === 'coastal') director.update(0.1);
      assert.strictEqual(sim.sky.timeOfDay, 22.5);
    }
    director.stop();
    director.start();
    assert.strictEqual(sim.sky.timeOfDay, 22.5);
  });
}

describe('Airborne demo handoff', () => {
  it('preserves climb throttle while releasing virtual controls at completion', () => {
    const sim = createMockSimulator('coastal');
    sim.controls.throttle = .92;
    let engineThrottle;
    sim.engines.setThrottle = value => {engineThrottle=value;};
    sim.controls.setVirtualInput('elevator', .2);
    const director = new DemoFlightDirector(sim);
    director.isActive = true;
    director.stop('Completed', false, { preserveThrottle: true });
    assert.equal(director.isActive,false);
    assert.equal(sim.controls.throttle,.92);
    assert.equal(engineThrottle,.92);
    assert.equal(sim.controls.getVirtualInput('elevator'),undefined);
    assert.equal(sim.controls.parkingBrake,false);
    // Ordinary stops retain the existing idle-throttle behavior.
    director.isActive=true;
    director.stop();
    assert.equal(sim.controls.throttle,0);
    assert.equal(engineThrottle,0);
  });

  it('hands a rolling airframe over with its wheel brakes still held', () => {
    const rolling = createMockSimulator('coastal');
    rolling.gear.onGround = true;
    rolling.telemetry.groundSpeedKnots = 95;
    const director = new DemoFlightDirector(rolling);
    director.isActive = true;
    director.stop();
    assert.equal(rolling.controls.parkingBrake, true);
    assert.equal(rolling.controls.brakes, 1);
    assert.equal(rolling.gear.brakes, 1);

    for (const [label, patch] of [
      ['stopped on the runway', { onGround: true, groundSpeedKnots: 0.2 }],
      ['airborne', { onGround: false, groundSpeedKnots: 140 }],
    ]) {
      const sim = createMockSimulator('coastal');
      sim.gear.onGround = patch.onGround;
      sim.telemetry.groundSpeedKnots = patch.groundSpeedKnots;
      const handedOff = new DemoFlightDirector(sim);
      handedOff.isActive = true;
      handedOff.stop();
      assert.equal(sim.controls.parkingBrake, false, `brakes release when handing off ${label}`);
      assert.equal(sim.gear.brakes, 0);
    }
  });
});

// Exercise each production stop path, keeping the notification alive across
// both locale changes instead of rendering it only at stop time.
describe('localized demo stop notifications', () => {
  const cases = [
    ['manual button', 'manual.control.engaged', (director, sim, handlers) => handlers.click()],
    ['Escape key', 'manual.control.engaged', (director, sim, handlers) => handlers.keydown({ key: 'Escape' })],
    ['terrain loading failure', 'could.not.load.lukla.terrain.refresh.and', (director, sim) => {
      director.waitingForTerrain = true;
      sim.currentTerrain = { loadError: 'failed' };
      director.update(0.1);
    }],
    ['terrain not ready', 'load.lukla.terrain.data.before.restarting.the', (director, sim) => {
      sim.currentTerrain = { isLoaded: false };
      director.luklaScenario.enterStage(DemoFlightDirector.LUKLA_STAGES.CLIFF_TAKEOFF);
    }],
    ['aircraft damage', 'lukla.demo.failed.aircraft.damage', (director, sim) => {
      sim.isCrashed = true;
      director.luklaScenario.update(0.1);
    }],
    ['Lukla completion', 'lukla.demo.complete.enjoy.your.flight', director => {
      director.setStage(DemoFlightDirector.LUKLA_STAGES.COMPLETED);
    }],
    ['coastal completion', 'demo.flight.complete.enjoy.your.flight', director => {
      director.start('coastal');
      director.setStage(DemoFlightDirector.COASTAL_STAGES.COMPLETED);
    }],
  ];

  for (const [name, key, stopDemo] of cases) {
    it(`${name} toast updates in place when language changes after stopping`, async () => {
      const { setLanguage, t, bindText } = await import('../src/i18n/index.js');
      const storage = { setItem() {} };
      const toast = { isConnected: true, textContent: '' };
      const sim = createMockSimulator();
      sim.showToast = render => {
        assert.strictEqual(typeof render, 'function', 'localized toast must retain its renderer');
        bindText(toast, render);
      };
      const director = new DemoFlightDirector(sim);
      const handlers = {};
      const originalWindow = globalThis.window;
      const originalDocument = globalThis.document;
      setLanguage('ko', storage);
      try {
        globalThis.window = { addEventListener: (type, listener) => { handlers[type] = listener; } };
        globalThis.document = {
          getElementById: id => id === 'btn-skip-demo'
            ? { addEventListener: (type, listener) => { handlers[type] = listener; } }
            : null,
        };
        director.initUI();
      } finally {
        if (originalWindow === undefined) delete globalThis.window;
        else globalThis.window = originalWindow;
        if (originalDocument === undefined) delete globalThis.document;
        else globalThis.document = originalDocument;
      }
      try {
        director.start('lukla');
        stopDemo(director, sim, handlers);
        assert.strictEqual(director.isActive, false);
        assert.strictEqual(toast.textContent, t(key));
        const korean = toast.textContent;
        setLanguage('en', storage);
        assert.strictEqual(toast.textContent, t(key));
        assert.notStrictEqual(toast.textContent, korean);
        setLanguage('ko', storage);
        assert.strictEqual(toast.textContent, korean);
        assert.strictEqual(director.isActive, false);
      } finally {
        toast.isConnected = false;
        setLanguage('ko', storage);
      }
    });
  }
});

for (const airport of ['coastal', 'lukla']) {
  it(`preserves explicit camera choices across demo stages and restart (${airport})`, () => {
    const sim = createMockSimulator(airport);
    sim.cameraSystem = new CameraSystem(new THREE.PerspectiveCamera(), null);
    const director = new DemoFlightDirector(sim);
    director.start(airport);
    sim.cameraSystem.setMode(CameraSystem.MODES.TOWER, true);
    director.onUserCameraChange();
    const stages = airport === 'coastal' ? DemoFlightDirector.COASTAL_STAGES : DemoFlightDirector.LUKLA_STAGES;
    for (const stage of Object.values(stages).filter(value => value >= 0 && value < stages.COMPLETED)) {
      director.setStage(stage);
      assert.equal(sim.cameraSystem.mode, CameraSystem.MODES.TOWER);
      sim.cameraSystem.showTemporaryView(CameraSystem.MODES.GEAR, 5);
      assert.equal(sim.cameraSystem.mode, CameraSystem.MODES.TOWER);
    }
    director.stop();
    director.start(airport);
    assert.equal(sim.cameraSystem.mode, CameraSystem.MODES.TOWER);
    sim.cameraSystem.setMode(CameraSystem.MODES.AUTO, true);
    director.onUserCameraChange();
    assert.equal(director.userCameraOverridden, false);
    director.setStage(stages.FINAL_APPROACH);
    assert.equal(sim.cameraSystem.autoSwitch, true);
    director.stop();
  });
}

it('routes Incheon manual control requests through voice challenge overlay when available', () => {
  const sim = createMockSimulator('incheon');
  sim.currentAircraftId = 'B738';
  sim.quaternion = new THREE.Quaternion();
  sim.gear = { cgGroundHeightM: 3.5, onGround: true };
  sim.aero = { setFlapPosition() {} };
  sim.aircraft = { group: new THREE.Group() };
  sim.scene = new THREE.Scene();
  sim.setPreset = () => {};
  let challengeTriggered = false;
  sim.voiceChallengeOverlay = {
    show({ options, onPass }) {
      challengeTriggered = true;
      assert.equal(options.length, 2);
      onPass({ option: options[0], score: 0.9 });
    },
    hide() {}
  };
  const director = new DemoFlightDirector(sim);
  director.start('incheon');
  assert.equal(director.isActive, true);
  director.requestManualControl();
  assert.equal(challengeTriggered, true, 'triggered voice challenge');
  assert.equal(director.isActive, false, 'stopped after voice challenge passed');
});

for (const phase of ['connecting', 'starting', 'flying']) {
  it(`blocks demo restart requests while multiplayer is ${phase}`, () => {
    const sim = createMockSimulator('coastal');
    sim.currentAircraftId = 'C172';
    sim.multiplayer = { active: true, room: { session: { state: phase } } };
    const director = new DemoFlightDirector(sim);
    director.requestRestart();
    assert.strictEqual(director.isRestartConfirmOpen, false);
    assert.strictEqual(director.isActive, false);
  });
}

it('blocks direct demo starts and stale restart confirmations until the room is left', () => {
  const sim = createMockSimulator('coastal');
  sim.currentAircraftId = 'C172';
  sim.multiplayer = { active: false };
  const director = new DemoFlightDirector(sim);
  director.setStage = () => {};
  director.requestRestart();
  assert.strictEqual(director.isRestartConfirmOpen, true);
  sim.multiplayer.active = true;
  const position = sim.position.clone(), velocity = sim.linearVelocity.clone();
  assert.strictEqual(director.start('coastal'), false);
  director.confirmRestart();
  assert.strictEqual(director.isRestartConfirmOpen, false);
  assert.strictEqual(director.isActive, false);
  assert.strictEqual(sim.controls.aircraftControlsDisabled, false);
  assert.ok(sim.position.equals(position)); assert.ok(sim.linearVelocity.equals(velocity));
  sim.multiplayer.active = false;
  director.requestRestart();
  assert.strictEqual(director.isRestartConfirmOpen, true, 'solo restart available again after leaving');
  director.confirmRestart();
  assert.strictEqual(director.isActive, true);
});

it('clears custom world origin and map place when demo starts directly', () => {
  const sim = createMockSimulator('coastal');
  const origins = [];
  let cleanups = 0;
  sim.setCustomWorldOrigin = origin => { origins.push(origin); };
  sim.stopAddonScenario = () => { cleanups++; };
  sim.activeMapPlace = { label: '21.78°N, 19.20°E', code: null };
  const director = new DemoFlightDirector(sim);
  director.setStage = () => {};
  director.start('coastal');
  assert.deepStrictEqual(origins, [null]);
  assert.strictEqual(sim.activeMapPlace, null);
  assert.strictEqual(cleanups, 1, 'demo start must tear down addon scenario state');
});

it('ignores a rejected airport switch from a superseded demo at the same airport', async () => {
  const sim = createMockSimulator('coastal');
  const pending = [];
  sim.setAirport = () => new Promise((resolve, reject) => pending.push({ resolve, reject }));
  const director = new DemoFlightDirector(sim);
  director.setStage = () => {};

  director.start('lukla');
  director.start('lukla');
  assert.strictEqual(director.waitingForTerrain, true);
  pending[0].reject(new Error('stale airport request'));
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(director.isActive, true);
  assert.strictEqual(director.waitingForTerrain, true);

  sim.activeAirport = 'lukla';
  pending[1].resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(director.isActive, true);
  assert.strictEqual(director.waitingForTerrain, false);
  director.stop();
});

it('launches every bundled demo profile at the registered opening stage', () => {
  const launches = [
    ['B738', 'coastal', 'classic', 'coastalScenario', 'PREFLIGHT_ORBIT'],
    ['B738', 'lukla', 'classic', 'luklaScenario', 'CLIFF_TAKEOFF'],
    ['B738', 'neon', 'neon-departure', 'neonDepartureScenario', 'LINEUP'],
    ['B738', 'incheon', 'incheon-departure', 'incheonDepartureScenario', 'GATE'],
    ['B738', 'incheon', 'jeju-bangkok-2503', 'jejuBangkokScenario', 'GATE'],
    ['B738', 'incheon', 'crosswind-landing', 'incheonCrosswindScenario', 'INTERCEPT'],
    ['B738', 'incheon', 'sihwa-tour', 'sihwaTourScenario', 'COAST'],
    ['C172', 'coastal', 'proximity', 'cessnaProximityScenario', 'SHIP_BUZZ'],
    ['C172', 'coastal', 'scenic', 'cessnaScenario', 'ESTABLISH'],
    ['C172', 'lukla', 'maneuvers', 'cessnaScenario', 'ESTABLISH'],
    ['C172', 'incheon', 'incheon-tour', 'incheonCessnaScenario', 'TAKEOFF'],
    ['C172', 'incheon', 'crosswind-landing', 'incheonCrosswindScenario', 'INTERCEPT'],
    ['C172', 'incheon', 'sihwa-tour', 'sihwaTourScenario', 'COAST'],
    ['F16', 'lukla', 'low-pass', 'f16Scenario', 'ESTABLISH'],
    ['F16', 'lukla', 'canyon-slalom', 'f16SlalomScenario', 'INGRESS'],
    ['F16', 'lukla', 'canyon-chase', 'f16CanyonScenario', 'INGRESS'],
    ['F16', 'incheon', 'gimpo-sortie', 'f16GimpoScenario', 'PREPARE'],
    ['F16', 'incheon', 'crosswind-landing', 'incheonCrosswindScenario', 'INTERCEPT'],
    ['F16', 'incheon', 'sihwa-tour', 'sihwaTourScenario', 'COAST'],
  ];

  for (const [aircraft, airport, profile, slot, opening] of launches) {
    const sim = createMockSimulator(airport);
    sim.currentAircraftId = aircraft;
    const director = new DemoFlightDirector(sim);
    let stage;
    director.setStage = value => { stage = value; };

    assert.notStrictEqual(director.start(airport, profile), false, profile);
    assert.strictEqual(director.profile, profile);
    assert.strictEqual(director.getActiveScenario(), director[slot], profile);
    assert.ok(Number.isInteger(stage), profile);
    assert.strictEqual(stage, director[slot].constructor.STAGES[opening], profile);
    director.stop();
  }
});

it('applies custom preferred start camera mode when starting a demo', () => {
  const sim = createMockSimulator('coastal');
  const cam = new CameraSystem(new THREE.PerspectiveCamera(), null);
  cam.hasCustomPreferredStartMode = () => true;
  cam.getPreferredStartMode = () => CameraSystem.MODES.WING;
  sim.cameraSystem = cam;
  const director = new DemoFlightDirector(sim);

  director.start('coastal', 'classic');
  assert.strictEqual(sim.cameraSystem.mode, CameraSystem.MODES.WING);
  assert.strictEqual(sim.cameraSystem.userModeSelected, true);
  director.stop();
});

it('does not apply preferred cockpit camera mode while running the lobby backdrop demo', () => {
  const sim = createMockSimulator('incheon');
  sim.currentAircraftId = 'B738';
  sim.gameFlow = { state: 'lobby' };
  const cam = new CameraSystem(new THREE.PerspectiveCamera(), null);
  let cockpitGateCalls = 0;
  cam.setCockpitInteriorGate(() => {
    cockpitGateCalls += 1;
    return 'loading';
  });
  cam.hasCustomPreferredStartMode = () => true;
  cam.getPreferredStartMode = () => CameraSystem.MODES.COCKPIT;
  sim.cameraSystem = cam;
  const director = new DemoFlightDirector(sim);
  director.setStage = () => {};

  director.start('incheon', 'incheon-departure');
  assert.strictEqual(cockpitGateCalls, 0, 'lobby demo start must not trigger cockpit interior download');
  assert.strictEqual(cam.userModeSelected, false);

  director.stop();
  assert.strictEqual(cockpitGateCalls, 0, 'lobby demo stop must not trigger cockpit interior download');
});
