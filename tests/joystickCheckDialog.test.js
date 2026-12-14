import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { JoystickCheckDialog } from '../src/ui/JoystickCheckDialog.js';
import { HotasController } from '../src/controls/HotasController.js';
import { setLanguage } from '../src/i18n/index.js';

class MockElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = {};
    this.hidden = false;
    this._textContent = '';
    this.value = '';
    this.checked = false;
    this.id = '';
  }

  get textContent() {
    return this._textContent;
  }

  set textContent(val) {
    this._textContent = String(val);
  }

  setAttribute(name, val) {
    this.attributes.set(name, String(val));
    if (name === 'id') this.id = String(val);
    if (name === 'value') this.value = String(val);
    if (name === 'style') {
      const parts = String(val).split(';').map(s => s.trim()).filter(Boolean);
      for (const p of parts) {
        const [k, v] = p.split(':').map(s => s.trim());
        if (k && v) {
          const camel = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.style[camel] = v;
        }
      }
    }
  }

  getAttribute(name) {
    return this.attributes.get(name) || null;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  get classList() {
    return {
      add: (cls) => {
        const current = (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
        if (!current.includes(cls)) current.push(cls);
        this.attributes.set('class', current.join(' '));
      },
      remove: (cls) => {
        const current = (this.getAttribute('class') || '').split(/\s+/).filter(c => c && c !== cls);
        this.attributes.set('class', current.join(' '));
      },
      toggle: (cls, force) => {
        const has = this.classList.contains(cls);
        const shouldAdd = force !== undefined ? force : !has;
        if (shouldAdd) this.classList.add(cls);
        else this.classList.remove(cls);
        return shouldAdd;
      },
      contains: (cls) => (this.getAttribute('class') || '').split(/\s+/).includes(cls),
    };
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  remove() {
    // noop
  }

  addEventListener(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(fn);
  }

  dispatchEvent(event) {
    const type = typeof event === 'string' ? event : event?.type;
    const fns = this.listeners.get(type) || [];
    for (const fn of fns) fn(event);
  }

  click() {
    this.dispatchEvent({ type: 'click', target: this });
  }

  get className() {
    return this.getAttribute('class') || '';
  }

  set className(val) {
    this.setAttribute('class', val);
  }

  matches(selector) {
    if (!selector) return false;
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    if (selector.includes('[') && selector.endsWith(']')) {
      const idx = selector.indexOf('[');
      const tag = selector.slice(0, idx);
      if (tag && this.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      const inner = selector.slice(idx + 1, -1);
      if (inner.includes('=')) {
        const [k, v] = inner.split('=');
        const cleanV = v.replace(/['"]/g, '');
        return this.getAttribute(k) === cleanV;
      }
      return this.hasAttribute(inner);
    }
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    const results = [];
    // If selector has comma, split
    if (selector.includes(',')) {
      const parts = selector.split(',').map(s => s.trim());
      for (const part of parts) {
        results.push(...this.querySelectorAll(part));
      }
      return Array.from(new Set(results));
    }

    const walk = (node) => {
      if (node !== this && node.matches(selector)) {
        results.push(node);
      }
      for (const child of node.children) {
        walk(child);
      }
    };
    walk(this);
    return results;
  }

  set innerHTML(html) {
    this.children = [];
    this._textContent = String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    // Parse tags into MockElements
    const tagRe = /<(\/?[a-zA-Z0-9]+)([^>]*?)>/g;
    let match;
    let currentSelect = null;
    while ((match = tagRe.exec(html)) !== null) {
      const tagName = match[1].toLowerCase();
      const attrsStr = match[2];
      if (tagName === '/select') {
        currentSelect = null;
        continue;
      }
      if (tagName.startsWith('/')) {
        continue;
      }
      const el = new MockElement(tagName);
      const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
      let a;
      while ((a = attrRe.exec(attrsStr)) !== null) {
        el.setAttribute(a[1], a[2] !== undefined ? a[2] : '');
      }

      if (tagName === 'select') {
        currentSelect = el;
        this.appendChild(el);
      } else if (tagName === 'option') {
        if (currentSelect) currentSelect.appendChild(el);
        this.appendChild(el);
      } else {
        this.appendChild(el);
      }
    }
  }
}

describe('JoystickCheckDialog - Initialization & DOM Structure', () => {
  let sim, mockStorage, savedPreferences, origDoc, origWin;

  beforeEach(() => {
    savedPreferences = {};
    mockStorage = {
      getItem: (key) => savedPreferences[key] || null,
      setItem: (key, val) => { savedPreferences[key] = val; },
    };

    const docElements = new Map();
    const docListeners = new Map();
    origDoc = globalThis.document;
    origWin = globalThis.window;

    const mockBody = new MockElement('body');
    globalThis.document = {
      body: mockBody,
      documentElement: { lang: '' },
      createElement: (tag) => new MockElement(tag),
      getElementById: (id) => docElements.get(id) || (mockBody.id === id ? mockBody : mockBody.querySelector(`#${id}`)),
      addEventListener: (event, fn) => {
        if (!docListeners.has(event)) docListeners.set(event, []);
        docListeners.get(event).push(fn);
      },
      dispatchEvent: (event) => {
        const type = typeof event === 'string' ? event : event?.type;
        for (const fn of (docListeners.get(type) || [])) fn(event);
      },
    };
    globalThis.window = {
      requestAnimationFrame: (cb) => setTimeout(cb, 10),
      cancelAnimationFrame: (id) => clearTimeout(id),
      addEventListener: () => {},
      removeEventListener: () => {},
      confirm: () => true,
    };

    const controls = {
      hotas: null,
      onUserInteract() {},
    };
    const hotas = new HotasController(controls, {
      profileOverride: 'auto',
      throttleInverted: false,
      pitchInverted: false,
      rudderMode: 'auto',
      deadzoneStick: 0.04,
      deadzoneRudder: 0.05,
      getGamepads: () => [],
    });
    controls.hotas = hotas;

    sim = {
      controls,
      storage: mockStorage,
    };
  });

  afterEach(() => {
    globalThis.document = origDoc;
    globalThis.window = origWin;
  });

  it('creates dialog DOM with full accessibility and interactive controls', () => {
    const dialog = new JoystickCheckDialog(sim);
    assert.ok(dialog.dialog !== null);
    assert.strictEqual(dialog.dialog.getAttribute('role'), 'dialog');
    assert.strictEqual(dialog.dialog.getAttribute('aria-modal'), 'true');
    assert.strictEqual(dialog.dialog.hidden, true);

    // Profile select
    const profileSelect = dialog.dialog.querySelector('[data-profile-select]');
    assert.ok(profileSelect !== null);
    assert.ok(profileSelect.querySelector('option[value="hotas-one"]'));
    assert.ok(profileSelect.querySelector('option[value="hotas-one-xbox"]'));

    // Flight meters
    assert.ok(dialog.dialog.querySelector('[data-val-pitch]'));
    assert.ok(dialog.dialog.querySelector('[data-val-roll]'));
    assert.ok(dialog.dialog.querySelector('[data-val-throttle]'));
    assert.ok(dialog.dialog.querySelector('[data-val-rudder]'));
    assert.ok(dialog.dialog.querySelector('[data-val-brakes]'));

    // Calibration toggles
    assert.ok(dialog.dialog.querySelector('[data-check-throttle-invert]'));
    assert.ok(dialog.dialog.querySelector('[data-check-pitch-invert]'));
    assert.ok(dialog.dialog.querySelector('[data-select-axes-layout]'));
    assert.ok(dialog.dialog.querySelector('[data-select-rudder-mode]'));
    assert.ok(dialog.dialog.querySelector('[data-range-deadzone]'));

    // Hardware tips
    assert.ok(dialog.dialog.querySelector('.joystick-tips-card'));
  });

  it('keeps every axis direction hint translated in English', () => {
    setLanguage('en', mockStorage);
    try {
      const dialog = new JoystickCheckDialog(sim);
      const hints = dialog.dialog.querySelectorAll('[data-i18n]')
        .filter(el => el.getAttribute('data-i18n').startsWith('joystick.axis.'));
      const keys = new Set(hints.map(el => el.getAttribute('data-i18n')));
      for (const axis of ['pitch', 'roll', 'throttle', 'rudder', 'brakes']) {
        for (const bound of ['min', 'max']) {
          assert.ok(keys.has(`joystick.axis.${axis}.${bound}`), `${axis} ${bound} hint must be translated`);
        }
      }
      for (const hint of hints) {
        assert.ok(hint.textContent.trim(), `${hint.getAttribute('data-i18n')} must render text`);
        assert.doesNotMatch(hint.textContent, /[가-힣]/, `${hint.getAttribute('data-i18n')} must be English`);
      }
    } finally {
      setLanguage('ko', mockStorage);
    }
  });

  it('opens and closes cleanly, syncing hotas config with form controls', () => {
    sim.controls.hotas.applyConfig({
      profileOverride: 'hotas-one-xbox',
      axesLayout: 'legacy',
      throttleInverted: true,
      pitchInverted: true,
      rudderMode: 'twist',
      deadzoneStick: 0.08,
    });

    const dialog = new JoystickCheckDialog(sim);
    dialog.open();

    assert.strictEqual(dialog.isOpen, true);
    assert.strictEqual(dialog.dialog.hidden, false);
    assert.strictEqual(dialog.profileSelect.value, 'hotas-one-xbox');
    assert.strictEqual(dialog.axesLayoutSelect.value, 'legacy');
    assert.strictEqual(dialog.throttleInvertCheck.checked, true);
    assert.strictEqual(dialog.pitchInvertCheck.checked, true);
    assert.strictEqual(dialog.rudderModeSelect.value, 'twist');
    assert.strictEqual(dialog.deadzoneSlider.value, '0.08');
    assert.strictEqual(dialog.deadzoneVal.textContent, '8%');

    dialog.close();
    assert.strictEqual(dialog.isOpen, false);
    assert.strictEqual(dialog.dialog.hidden, true);
  });

  it('updates hotas settings and persists preferences on input changes', () => {
    const dialog = new JoystickCheckDialog(sim);
    dialog.open();

    // Change profile
    dialog.profileSelect.value = 'hotas-one';
    dialog.profileSelect.dispatchEvent(new Event('change'));
    assert.strictEqual(sim.controls.hotas.profileOverride, 'hotas-one');

    // Change axes layout
    dialog.axesLayoutSelect.value = 'legacy';
    dialog.axesLayoutSelect.dispatchEvent(new Event('change'));
    assert.strictEqual(sim.controls.hotas.axesLayout, 'legacy');

    // Toggle throttle invert
    dialog.throttleInvertCheck.checked = true;
    dialog.throttleInvertCheck.dispatchEvent(new Event('change'));
    assert.strictEqual(sim.controls.hotas.throttleInverted, true);

    // Toggle pitch invert
    dialog.pitchInvertCheck.checked = true;
    dialog.pitchInvertCheck.dispatchEvent(new Event('change'));
    assert.strictEqual(sim.controls.hotas.pitchInverted, true);

    // Change rudder mode
    dialog.rudderModeSelect.value = 'pedals';
    dialog.rudderModeSelect.dispatchEvent(new Event('change'));
    assert.strictEqual(sim.controls.hotas.rudderMode, 'pedals');

    // Deadzone slider
    dialog.deadzoneSlider.value = '0.07';
    dialog.deadzoneSlider.dispatchEvent(new Event('input'));
    assert.strictEqual(sim.controls.hotas.deadzoneStick, 0.07);
    assert.strictEqual(dialog.deadzoneVal.textContent, '7%');

    // Stick center sensitivity slider
    dialog.stickSensitivitySlider.value = '0.75';
    dialog.stickSensitivitySlider.dispatchEvent(new Event('input'));
    assert.strictEqual(sim.controls.hotas.stickSensitivity, 0.75);
    assert.strictEqual(dialog.stickSensitivityVal.textContent, '75%');

    // Verify storage persistence
    const saved = JSON.parse(mockStorage.getItem('flight3d.preferences.v1') || '{}');
    assert.ok(saved.joystick);
    assert.strictEqual(saved.joystick.profileOverride, 'hotas-one');
    assert.strictEqual(saved.joystick.axesLayout, 'legacy');
    assert.strictEqual(saved.joystick.throttleInverted, true);
    assert.strictEqual(saved.joystick.pitchInverted, true);
    assert.strictEqual(saved.joystick.rudderMode, 'pedals');
    assert.strictEqual(saved.joystick.deadzoneStick, 0.07);
    assert.strictEqual(saved.joystick.stickSensitivity, 0.75);

    dialog.close();
  });

  it('saves combat button assignments and removes duplicate assignments', () => {
    const dialog = new JoystickCheckDialog(sim);
    dialog.open();
    const missile = dialog.dialog.querySelector('[data-combat-button="missile"]');
    const chaff = dialog.dialog.querySelector('[data-combat-button="chaff"]');
    assert.ok(missile.querySelector('option[value="64"]'));
    missile.value = '64'; missile.dispatchEvent(new Event('change'));
    assert.strictEqual(sim.controls.hotas.getConfig().combatButtons.missile, 64);
    missile.value = '3'; missile.dispatchEvent(new Event('change'));
    assert.strictEqual(sim.controls.hotas.getConfig().combatButtons.missile, 3);
    assert.strictEqual(dialog.getButtonActionLabel(3, 'hotas-one'), '미사일 발사');
    assert.strictEqual(dialog.getButtonActionLabel(3, 'hotas-one-xbox'), '미사일 발사');
    chaff.value = '3'; chaff.dispatchEvent(new Event('change'));
    assert.strictEqual(missile.value, '-1');
    assert.strictEqual(dialog.getButtonActionLabel(3, 'hotas-one'), '채프 (미구현)');
    const saved = JSON.parse(mockStorage.getItem('flight3d.preferences.v1'));
    assert.strictEqual(saved.joystick.combatButtons.chaff, 3);
    assert.strictEqual(saved.joystick.combatButtons.missile, -1);
    dialog.close();
  });

  it('learns a fresh controller button press, ignores held buttons, and cancels safely', () => {
    const pad = { id: 'T.Flight Hotas One', index: 0, axes: [0, 0, 0, 0, 0], buttons: Array.from({ length: 4 }, () => ({ pressed: false, value: 0 })) };
    sim.controls.hotas.getGamepadsFn = () => [pad];
    sim.controls.hotas.applyConfig({ combatButtons: { target: 2 } });
    const dialog = new JoystickCheckDialog(sim);
    dialog.open();
    const learn = dialog.dialog.querySelector('[data-learn-button="missile"]');
    pad.buttons[1] = { pressed: true, value: 1 };
    learn.click(); dialog.updateTelemetry();
    assert.equal(sim.controls.hotas.combatButtons.missile, -1, 'already held input must not be captured');
    pad.buttons[1] = { pressed: false, value: 0 }; dialog.updateTelemetry();
    pad.buttons[2] = { pressed: true, value: 1 }; dialog.updateTelemetry();
    assert.equal(sim.controls.hotas.combatButtons.missile, 2);
    assert.equal(sim.controls.hotas.combatButtons.target, -1, 'duplicate assignment is removed');
    assert.equal(JSON.parse(mockStorage.getItem('flight3d.preferences.v1')).joystick.combatButtons.missile, 2);
    assert.equal(dialog.buttonLearning, null);
    learn.click(); learn.click();
    pad.buttons[3] = { pressed: true, value: 1 }; dialog.updateTelemetry();
    assert.equal(sim.controls.hotas.combatButtons.missile, 2, 'cancel keeps the old mapping');
    learn.click(); dialog.close();
    assert.equal(dialog.buttonLearning, null);
  });

  it('asks before replacing existing combat and default assignments and keeps them on cancel', () => {
    const pad = { id: 'T.Flight Hotas One', index: 0, axes: [0, 0, 0, 0, 0], buttons: Array.from({ length: 4 }, () => ({ pressed: false, value: 0 })) };
    sim.controls.hotas.getGamepadsFn = () => [pad];
    sim.controls.hotas.applyConfig({ combatButtons: { target: 2 } });
    let prompt = '';
    window.confirm = text => { prompt = text; return false; };
    const dialog = new JoystickCheckDialog(sim);
    dialog.open();
    const missile = dialog.dialog.querySelector('[data-combat-button="missile"]');
    missile.value = '2'; missile.dispatchEvent(new Event('change'));
    assert.match(prompt, /표적 전환/);
    assert.equal(missile.value, '-1');
    assert.equal(sim.controls.hotas.combatButtons.target, 2);
    assert.equal(sim.controls.hotas.combatButtons.missile, -1);
    const learn = dialog.dialog.querySelector('[data-learn-button="missile"]');
    learn.click(); pad.buttons[1] = { pressed: true, value: 1 }; dialog.updateTelemetry();
    assert.match(prompt, /스포일러/);
    assert.equal(sim.controls.hotas.combatButtons.missile, -1);
    window.confirm = () => true;
    pad.buttons[1] = { pressed: false, value: 0 }; dialog.updateTelemetry();
    learn.click(); pad.buttons[1] = { pressed: true, value: 1 }; dialog.updateTelemetry();
    assert.equal(sim.controls.hotas.combatButtons.missile, 1);
    dialog.close();
  });

  it('reports mapping changes and one diagnostic event per button press', () => {
    const events = [];
    sim.analytics = { trackEvent: (name, props) => events.push({ name, props }) };
    const pad = { id: 'T.Flight Hotas One', index: 0, axes: [0, 0, 0, 0, 0], buttons: [{ pressed: false, value: 0 }, { pressed: false, value: 0 }] };
    sim.controls.hotas.getGamepadsFn = () => [pad];
    const dialog = new JoystickCheckDialog(sim);
    dialog.open();
    const missile = dialog.dialog.querySelector('[data-combat-button="missile"]');
    missile.value = '1'; missile.dispatchEvent(new Event('change'));
    assert.strictEqual(events[0].name, 'joystick_combat_mapping_changed');
    assert.strictEqual(events[0].props.button, 1);
    pad.buttons[1] = { pressed: true, value: 1 };
    dialog.updateTelemetry(); dialog.updateTelemetry();
    assert.strictEqual(events.filter(e => e.name === 'joystick_combat_button_tested').length, 1);
    pad.buttons[1] = { pressed: false, value: 0 }; dialog.updateTelemetry();
    pad.buttons[1] = { pressed: true, value: 1 }; dialog.updateTelemetry();
    assert.strictEqual(events.filter(e => e.name === 'joystick_combat_button_tested').length, 2);
    dialog.close();
  });

  it('restores default configuration on reset button click', () => {
    sim.controls.hotas.applyConfig({
      profileOverride: 'hotas-one-xbox',
      axesLayout: 'legacy',
      throttleInverted: true,
      pitchInverted: true,
      rudderMode: 'pedals',
      deadzoneStick: 0.12,
    });

    const dialog = new JoystickCheckDialog(sim);
    dialog.open();
    assert.strictEqual(sim.controls.hotas.profileOverride, 'hotas-one-xbox');

    const resetBtn = dialog.dialog.querySelector('[data-joystick-reset]');
    assert.ok(resetBtn !== null);
    resetBtn.click();

    assert.strictEqual(sim.controls.hotas.profileOverride, 'auto');
    assert.strictEqual(sim.controls.hotas.axesLayout, 'auto');
    assert.strictEqual(sim.controls.hotas.throttleInverted, false);
    assert.strictEqual(sim.controls.hotas.pitchInverted, false);
    assert.strictEqual(sim.controls.hotas.rudderMode, 'auto');
    assert.strictEqual(sim.controls.hotas.deadzoneStick, 0.04);

    assert.strictEqual(dialog.profileSelect.value, 'auto');
    assert.strictEqual(dialog.axesLayoutSelect.value, 'auto');
    assert.strictEqual(dialog.throttleInvertCheck.checked, false);
    assert.strictEqual(dialog.pitchInvertCheck.checked, false);
    assert.strictEqual(dialog.rudderModeSelect.value, 'auto');
    assert.strictEqual(dialog.deadzoneSlider.value, '0.04');

    dialog.close();
  });

  it('renders live telemetry, connection badge, and button highlights when controller is active', () => {
    const mockGamepad = {
      id: 'Thrustmaster T.Flight Hotas One (Vendor: 044f Product: b68b)',
      index: 0,
      mapping: '',
      axes: [0.6, -0.8, 0.5, -1.0, 0.0], // Roll right, Pitch down (dive), Rudder right (0.5), TOGA (-1.0), Rocker 0.0
      buttons: [
        { pressed: true, value: 1.0 }, // Trigger pressed
        { pressed: false, value: 0.0 },
        { pressed: true, value: 1.0 }, // Button 2 pressed
      ],
    };
    sim.controls.hotas.getGamepadsFn = () => [mockGamepad];

    const dialog = new JoystickCheckDialog(sim);
    dialog.open();

    try {
      // Run one telemetry cycle
      sim.controls.hotas.update(1 / 60);
      dialog.updateTelemetry();

      // Check device badge
      assert.strictEqual(dialog.statusBadge.classList.contains('connected'), true);
      assert.strictEqual(dialog.nameEl.textContent, 'Thrustmaster T.Flight Hotas One');

      // Check meters
      assert.ok(dialog.valPitch.textContent.includes('Dive'));
      assert.ok(dialog.valRoll.textContent.includes('Right'));
      assert.ok(dialog.valThrottle.textContent.includes('TOGA 100%'));
      assert.ok(dialog.valBrakes.textContent.includes('100%'));

      // Check button highlights
      assert.strictEqual(dialog.buttonsGrid.children.length >= 16, true);
      assert.strictEqual(dialog.buttonsGrid.children[0].classList.contains('is-pressed'), true);
      assert.strictEqual(dialog.buttonsGrid.children[1].classList.contains('is-pressed'), false);
      assert.strictEqual(dialog.buttonsGrid.children[2].classList.contains('is-pressed'), true);

      // Check rudder source display & throttle indicator
      assert.ok(dialog.sourceThrottle);
      assert.ok(dialog.sourceThrottle.textContent.includes('Axis 3'));
      assert.ok(dialog.sourceRudder);
      assert.ok(dialog.sourceRudder.textContent.length > 0);
      assert.ok(dialog.sourceRudder.textContent.includes('Axis 2'));

      // Verify floating pin detection badge
      mockGamepad.axes = [0, 0, 0.0, 1.0, 1.0]; // Floating Axis 4 at 1.0, twist at 0.0, throttle at 1.0
      sim.controls.hotas.update(1 / 60);
      dialog.updateTelemetry();
      assert.strictEqual(dialog.sourceRudder.classList.contains('warning'), true);
      assert.ok(dialog.sourceRudder.textContent.includes('부유 핀') || dialog.sourceRudder.textContent.includes('Floating'));
    } finally {
      dialog.close();
    }
  });

  it('activates diagnostic mode while open so meters respond with flight input blocked', async () => {
    const mockGamepad = {
      id: 'Thrustmaster T.Flight Hotas One (Vendor: 044f Product: b68b)',
      index: 0,
      mapping: '',
      axes: [0.6, -0.8, 0.5, -1.0, 0.0], // Roll right, Pitch down, Rudder right, TOGA
      buttons: [{ pressed: true, value: 1.0 }],
    };
    sim.controls.inputBlocked = true; // exactly the frozen-menu state that used to kill the meters
    sim.controls.hotas.getGamepadsFn = () => [mockGamepad];

    const dialog = new JoystickCheckDialog(sim);
    assert.strictEqual(sim.controls.hotas.diagnosticActive, false);

    dialog.open();
    try {
      assert.strictEqual(sim.controls.hotas.diagnosticActive, true, 'Open dialog must request diagnostic sampling');

      // Let the dialog's own rAF loop drive hotas.update; the flight loop is frozen.
      await new Promise((resolve) => setTimeout(resolve, 40));

      assert.ok(dialog.valRoll.textContent.includes('Right'), `Roll meter live while blocked, got "${dialog.valRoll.textContent}"`);
      assert.ok(dialog.valPitch.textContent.includes('Dive'), `Pitch meter live while blocked, got "${dialog.valPitch.textContent}"`);
      assert.ok(dialog.valThrottle.textContent.includes('TOGA 100%'), `Throttle meter live while blocked, got "${dialog.valThrottle.textContent}"`);
      assert.strictEqual(sim.controls.throttle, undefined, 'Diagnostic mode must not write aircraft controls');
    } finally {
      dialog.close();
    }
    assert.strictEqual(sim.controls.hotas.diagnosticActive, false, 'Closing the dialog ends diagnostic mode');
  });

  it('starts calibration wizard, captures baseline, steps through all axes, and applies custom mapping', () => {
    const mockGamepad = {
      id: 'Thrustmaster T.Flight Hotas One (Vendor: 044f Product: b68b)',
      index: 0,
      mapping: '',
      axes: [0.0, 0.0, 0.0, 1.0, 0.0], // Initial state: Stick centered, Throttle at Idle (1.0)
      buttons: [{ pressed: false, value: 0.0 }, { pressed: false, value: 0.0 }],
    };
    sim.controls.hotas.getGamepadsFn = () => [mockGamepad];

    const dialog = new JoystickCheckDialog(sim);
    dialog.open();

    try {
      // 1. Initial State: Wizard not active, calibrated badge hidden
      assert.strictEqual(dialog.wizardActive, false);
      assert.strictEqual(dialog.wizardPanel.style.display, 'none');
      assert.strictEqual(dialog.calibratedBadge.style.display, 'none');

      // 2. Start Wizard
      dialog.btnStartWizard.click();
      assert.strictEqual(dialog.wizardActive, true);
      assert.strictEqual(dialog.wizardStep, 1);
      assert.strictEqual(dialog.wizardPanel.style.display, 'block');
      assert.ok(dialog.wizardTitle.textContent.includes('초기 기준점') || dialog.wizardTitle.textContent.includes('Baseline'));

      // 3. Step 1 -> Next: Capture Baseline (Idle: Axis 3 is 1.0)
      dialog.btnWizardNext.click();
      assert.strictEqual(dialog.wizardStep, 2);
      assert.deepStrictEqual(dialog.wizardBaseline, [0.0, 0.0, 0.0, 1.0, 0.0]);

      // 4. Step 2 (Roll): Move stick to Right (Axis 0 = 0.8)
      mockGamepad.axes[0] = 0.8;
      sim.controls.hotas.update(1 / 60);
      dialog.updateTelemetry();
      assert.strictEqual(dialog.wizardCandidate, 0);
      assert.ok(dialog.wizardDetected.textContent.includes('Axis 0'));
      dialog.btnWizardNext.click();
      assert.strictEqual(dialog.wizardStep, 3);
      assert.strictEqual(dialog.wizardMapping.rollAxis, 0);

      // 5. Step 3 (Pitch): Move stick forward (Axis 1 = -0.9)
      mockGamepad.axes[0] = 0.0;
      mockGamepad.axes[1] = -0.9;
      sim.controls.hotas.update(1 / 60);
      dialog.updateTelemetry();
      assert.strictEqual(dialog.wizardCandidate, 1);
      assert.ok(dialog.wizardDetected.textContent.includes('Axis 1'));
      dialog.btnWizardNext.click();
      assert.strictEqual(dialog.wizardStep, 4);
      assert.strictEqual(dialog.wizardMapping.pitchAxis, 1);

      // 6. Step 4 (Throttle): Push throttle forward to TOGA (Axis 3: 1.0 -> -1.0)
      mockGamepad.axes[1] = 0.0;
      mockGamepad.axes[3] = -1.0;
      sim.controls.hotas.update(1 / 60);
      dialog.updateTelemetry();
      assert.strictEqual(dialog.wizardCandidate, 3);
      assert.ok(dialog.wizardDetected.textContent.includes('Axis 3'));
      dialog.btnWizardNext.click();
      assert.strictEqual(dialog.wizardStep, 5);
      assert.strictEqual(dialog.wizardMapping.throttleAxis, 3);
      assert.strictEqual(dialog.wizardMapping.throttleIdleVal, 1.0);
      assert.strictEqual(dialog.wizardMapping.throttleMaxVal, -1.0);

      // 7. Step 5 (Rudder): Squeeze rocker paddle on Axis 4 (0.0 -> 0.7)
      mockGamepad.axes[4] = 0.7;
      sim.controls.hotas.update(1 / 60);
      dialog.updateTelemetry();
      assert.strictEqual(dialog.wizardCandidate, 4);
      assert.ok(dialog.wizardDetected.textContent.includes('Axis 4'));
      dialog.btnWizardNext.click();
      assert.strictEqual(dialog.wizardStep, 6);
      assert.strictEqual(dialog.wizardMapping.rudderAxis, 4);

      // 8. Step 6 (Brakes): Press main trigger (Button 0)
      mockGamepad.axes[4] = 0.0;
      mockGamepad.buttons[0] = { pressed: true, value: 1.0 };
      sim.controls.hotas.update(1 / 60);
      dialog.updateTelemetry();
      assert.strictEqual(dialog.wizardCandidate, 0);
      assert.ok(dialog.wizardDetected.textContent.includes('Button 0'));
      dialog.btnWizardNext.click();
      assert.strictEqual(dialog.wizardStep, 7);
      assert.strictEqual(dialog.wizardMapping.brakesButton, 0);

      // 9. Step 7 (Summary): Click Save
      assert.strictEqual(dialog.wizardSummary.style.display, 'block');
      assert.ok(dialog.wizardSummary.textContent.includes('Axis 0'));
      assert.ok(dialog.wizardSummary.textContent.includes('Axis 1'));
      assert.ok(dialog.wizardSummary.textContent.includes('Axis 3'));
      assert.ok(dialog.wizardSummary.textContent.includes('Axis 4'));
      dialog.btnWizardNext.click();

      // 10. Verify wizard finished and customMapping applied
      assert.strictEqual(dialog.wizardActive, false);
      assert.strictEqual(dialog.wizardPanel.style.display, 'none');
      const hotasCfg = sim.controls.hotas.getConfig();
      assert.ok(hotasCfg.customMapping);
      assert.strictEqual(hotasCfg.customMapping.throttleAxis, 3);
      assert.strictEqual(hotasCfg.customMapping.rudderAxis, 4);
      assert.strictEqual(dialog.calibratedBadge.style.display, 'inline-block');
      assert.strictEqual(dialog.btnResetCal.style.display, 'inline-block');

      // Telemetry should now show [맞춤 보정: Axis ...]
      dialog.updateTelemetry();
      assert.ok(dialog.sourceThrottle.textContent.includes('맞춤 보정: Axis 3'));
      assert.ok(dialog.sourceRudder.textContent.includes('맞춤 보정: Axis 4'));
    } finally {
      dialog.close();
    }
  });

  it('supports skipping steps and resetting custom calibration', () => {
    const mockGamepad = {
      id: 'Thrustmaster T.Flight Hotas One (Vendor: 044f Product: b68b)',
      index: 0,
      mapping: '',
      axes: [0.0, 0.0, 0.0, 1.0, 0.0],
      buttons: [{ pressed: false, value: 0.0 }],
    };
    sim.controls.hotas.getGamepadsFn = () => [mockGamepad];

    const dialog = new JoystickCheckDialog(sim);
    dialog.open();

    try {
      dialog.btnStartWizard.click();
      dialog.btnWizardNext.click(); // Baseline
      assert.strictEqual(dialog.wizardStep, 2);

      // Skip Roll -> defaults to 0
      dialog.btnWizardSkip.click();
      assert.strictEqual(dialog.wizardStep, 3);
      assert.strictEqual(dialog.wizardMapping.rollAxis, 0);

      // Skip Pitch -> defaults to 1
      dialog.btnWizardSkip.click();
      assert.strictEqual(dialog.wizardStep, 4);
      assert.strictEqual(dialog.wizardMapping.pitchAxis, 1);

      // Skip Throttle -> defaults to 3
      dialog.btnWizardSkip.click();
      assert.strictEqual(dialog.wizardStep, 5);
      assert.strictEqual(dialog.wizardMapping.throttleAxis, 3);

      // Skip Rudder -> defaults to 2
      dialog.btnWizardSkip.click();
      assert.strictEqual(dialog.wizardStep, 6);
      assert.strictEqual(dialog.wizardMapping.rudderAxis, 2);

      // Skip Brakes -> defaults to 0
      dialog.btnWizardSkip.click();
      assert.strictEqual(dialog.wizardStep, 7);
      assert.strictEqual(dialog.wizardMapping.brakesButton, 0);

      // Save
      dialog.btnWizardNext.click();
      assert.strictEqual(dialog.wizardActive, false);
      assert.ok(sim.controls.hotas.getConfig().customMapping);

      // Reset Custom Calibration
      dialog.btnResetCal.click();
      assert.strictEqual(sim.controls.hotas.getConfig().customMapping, null);
      assert.strictEqual(dialog.calibratedBadge.style.display, 'none');
      assert.strictEqual(dialog.btnResetCal.style.display, 'none');
    } finally {
      dialog.close();
    }
  });
});
