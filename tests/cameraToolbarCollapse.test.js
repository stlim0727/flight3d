import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initFlightPanels } from '../src/ui/FlightPanels.js';

class MockClassList {
  constructor() {
    this._classes = new Set();
  }
  add(...names) { names.forEach(n => this._classes.add(n)); }
  remove(...names) { names.forEach(n => this._classes.delete(n)); }
  contains(name) { return this._classes.has(name); }
  toggle(name, force) {
    if (force !== undefined) {
      if (force) this._classes.add(name);
      else this._classes.delete(name);
      return force;
    }
    if (this._classes.has(name)) {
      this._classes.delete(name);
      return false;
    }
    this._classes.add(name);
    return true;
  }
}

class MockElement {
  constructor(tag = 'div', id = '', registry = null) {
    this.tagName = tag.toUpperCase();
    this._id = id;
    this.registry = registry;
    this.className = '';
    this.classList = new MockClassList();
    this.children = [];
    this.attributes = new Map();
    this.style = { setProperty() {}, removeProperty() {} };
    this.hidden = false;
    this.listeners = new Map();
    this.dataset = {};
    if (id && registry) registry.set(id, this);
  }
  get id() { return this._id; }
  set id(val) {
    this._id = val;
    if (val && this.registry) this.registry.set(val, this);
  }
  set innerHTML(html) {
    this._innerHTML = html;
    const idMatches = [...html.matchAll(/id="([^"]+)"/g)];
    for (const match of idMatches) {
      const el = new MockElement('div', match[1]);
      this.children.push(el);
    }
  }
  get scrollWidth() { return 100; }
  get scrollLeft() { return 0; }
  set scrollLeft(v) {}
  getBoundingClientRect() {
    return { top: 0, bottom: 44, left: 0, right: 100, width: 100, height: 44 };
  }
  getClientRects() { return [this.getBoundingClientRect()]; }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  hasAttribute(k) { return this.attributes.has(k); }
  getAttribute(k) { return this.attributes.get(k) ?? null; }
  append(...nodes) {
    for (const node of nodes) {
      if (node) {
        node.parentElement = this;
        this.children.push(node);
      }
    }
  }
  insertBefore(node) { this.append(node); return node; }
  closest() { return null; }
  matches() { return false; }
  prepend(...nodes) {
    for (const node of nodes.reverse()) {
      if (node) this.children.unshift(node);
    }
  }
  addEventListener(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(fn);
  }
  dispatchEvent(event) {
    const handlers = this.listeners.get(event.type) || [];
    for (const fn of handlers) fn(event);
  }
  click() {
    this.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
  }
  blur() {}
  focus() {}
  querySelector(sel) {
    if (sel.startsWith('#')) {
      const id = sel.slice(1);
      return this.children.find(c => c.id === id) || null;
    }
    return null;
  }
  querySelectorAll() { return []; }
}

test('camera toolbar collapse/expand toggle button lifecycle and interaction', () => {
  const elements = new Map();
  const createElement = (tag, id = '') => {
    return new MockElement(tag, id, elements);
  };

  // Setup DOM fixtures required by initFlightPanels
  const hudOverlay = createElement('div', 'hud-overlay');
  const pilotageMap = createElement('details', 'pilotage-map');
  const mapSummary = createElement('summary');
  pilotageMap.querySelector = sel => sel === 'summary' ? mapSummary : null;
  hudOverlay.append(pilotageMap);
  const strip = createElement('div');
  strip.className = 'hud-strip';
  hudOverlay.append(strip);

  createElement('button', 'btn-fullscreen');
  const apBar = createElement('div', 'ap-bar');
  apBar.append(createElement('button', 'btn-ap-toggle'));
  createElement('div', 'ap-panel');
  const povActions = createElement('div', 'pov-actions-bar');
  povActions.append(
    createElement('button', 'btn-camera-back'),
    createElement('button', 'btn-cockpit-pov'),
  );
  createElement('button', 'btn-skip-demo');
  createElement('section', 'lobby-settings');
  createElement('button', 'btn-gear');
  createElement('button', 'btn-flaps-ret');
  createElement('button', 'btn-flaps-ext');
  createElement('button', 'btn-spoilers');
  createElement('button', 'btn-reverser');

  const stored = new Map();
  const prevDoc = globalThis.document;
  const prevWindow = globalThis.window;
  const prevStorage = globalThis.localStorage;

  globalThis.localStorage = {
    getItem: k => stored.get(k) ?? null,
    setItem: (k, v) => stored.set(k, String(v)),
    removeItem: k => stored.delete(k)
  };

  globalThis.document = {
    getElementById: id => elements.get(id) || null,
    querySelector: sel => sel === '.hud-strip' ? strip : null,
    querySelectorAll: () => [],
    createElement: tag => new MockElement(tag, '', elements),
    documentElement: new MockElement('html'),
    body: new MockElement('body'),
    addEventListener: () => {}
  };

  globalThis.window = {
    addEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {} })
  };

  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.getComputedStyle = () => ({ display: 'flex', maxWidth: '800px' });

  try {
    let selectedMode = null;
    let unfolds = 0, folds = 0;
    initFlightPanels({
      onSelectCamera: mode => { selectedMode = mode; },
      onMapUnfold: () => { unfolds++; },
      onMapFold: () => { folds++; },
      onAdjustTrim: () => {},
      onToggleParkingBrake: () => {},
      toolbarHidden: []
    });

    const cameraStrip = elements.get('camera-strip');
    const toggleBtn = elements.get('btn-camera-toggle');

    assert.ok(cameraStrip, '#camera-strip must exist');
    assert.ok(toggleBtn, '#btn-camera-toggle must exist inside camera controls');

    // Initially uncollapsed on desktop
    assert.equal(cameraStrip.classList.contains('is-collapsed'), false);
    assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');

    // Click toggle to collapse
    toggleBtn.click();
    assert.equal(cameraStrip.classList.contains('is-collapsed'), true);
    assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(globalThis.localStorage.getItem('flight3d_camera_strip_collapsed'), 'true');

    // Clicking the active camera button while collapsed expands it without selecting camera
    selectedMode = null;
    const chaseBtn = elements.get('btn-cam-chase');
    assert.ok(chaseBtn, 'chase camera button exists');
    chaseBtn.click();
    assert.equal(cameraStrip.classList.contains('is-collapsed'), false);
    assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(globalThis.localStorage.getItem('flight3d_camera_strip_collapsed'), 'false');
    assert.equal(selectedMode, null, 'onSelectCamera must not be invoked when uncollapsing via camera button click');

    // Clicking camera button when already expanded selects the camera
    const cockpitBtn = elements.get('btn-cam-cockpit');
    assert.ok(cockpitBtn, 'cockpit camera button exists');
    cockpitBtn.click();
    assert.equal(selectedMode, 0, 'onSelectCamera is invoked when selecting camera in expanded strip');

    // Paper rustles when the pilot opens or folds the sheet, never for clicks
    // inside it or when the game closes it (crash, leaving the flight).
    const map = elements.get('pilotage-map');
    const pilotToggle = () => {
      elements.get('btn-pilotage-map').click();
      map.open = !map.open;
      map.dispatchEvent({ type: 'toggle' });
    };
    pilotToggle();
    assert.deepEqual([unfolds, folds], [1, 0], 'opening the map plays the unfold sound once');
    map.click();
    assert.deepEqual([unfolds, folds], [1, 0], 'clicks inside the map stay silent');
    pilotToggle();
    assert.deepEqual([unfolds, folds], [1, 1], 'folding it plays the fold sound once');
    pilotToggle();
    map.open = false;
    map.dispatchEvent({ type: 'toggle' });
    assert.deepEqual([unfolds, folds], [2, 1], 'a game-initiated close stays silent');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWindow;
    globalThis.localStorage = prevStorage;
  }
});

test('camera strip toggle and selection work in flight-strip-v2 spectator mode', () => {
  const prevDoc = globalThis.document;
  const prevWindow = globalThis.window;
  const prevStorage = globalThis.localStorage;
  const prevObserver = globalThis.MutationObserver;

  const elements = new Map();
  for (const id of [
    'hud-overlay', 'pilotage-map', 'btn-fullscreen', 'ap-bar', 'ap-panel',
    'menu-toggle', 'btn-skip-demo', 'demo-banner', 'btn-demo-open', 'lobby-settings',
    'btn-gear', 'btn-flaps-ret', 'btn-flaps-ext', 'btn-spoilers', 'btn-reverser',
    'btn-cam-reset', 'btn-yokes', 'btn-diag', 'btn-help', 'btn-ap-toggle',
    'btn-camera-back', 'btn-cockpit-pov'
  ]) {
    const el = new MockElement(id === 'pilotage-map' ? 'details' : 'div');
    el.id = id;
    el.closest = () => null;
    elements.set(id, el);
  }
  const povParent = new MockElement('div');
  povParent.append(elements.get('btn-cockpit-pov'));

  const strip = new MockElement('div');
  strip.className = 'hud-strip';
  const createTracked = (tag) => {
    const el = new MockElement(tag);
    Object.defineProperty(el, 'id', {
      get() { return this._id; },
      set(val) {
        this._id = val;
        elements.set(val, this);
      },
      configurable: true
    });
    return el;
  };

  const store = new Map();
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v))
  };
  globalThis.document = {
    getElementById: id => elements.get(id) ?? null,
    querySelector: sel => sel === '.hud-strip' ? strip : null,
    querySelectorAll: () => [],
    createElement: tag => createTracked(tag),
    addEventListener: () => {},
    documentElement: new MockElement('html'),
    body: new MockElement('body')
  };
  globalThis.document.body.dataset.flow = 'flight';
  globalThis.document.body.classList.add('squadron-spectating');

  globalThis.window = {
    addEventListener: () => {},
    matchMedia: () => ({ matches: true, addEventListener: () => {} })
  };

  const observers = [];
  globalThis.MutationObserver = class {
    constructor(cb) { this.cb = cb; }
    observe() { observers.push(this.cb); }
    disconnect() {}
  };

  try {
    let selectedMode = null;
    initFlightPanels({
      onSelectCamera: mode => { selectedMode = mode; },
      onAdjustTrim: () => {},
      onToggleParkingBrake: () => {},
      toolbarHidden: []
    });

    const cameraStrip = elements.get('camera-strip');
    const toggleBtn = elements.get('btn-camera-toggle');
    assert.equal(globalThis.document.body.classList.contains('flight-strip-v2'), true);
    assert.equal(cameraStrip.hidden, true);

    toggleBtn.click();
    assert.equal(cameraStrip.hidden, false, 'clicking camera toggle opens #camera-strip in spectator mode');
    assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');

    // Body class mutations in spectator mode must not close the open camera strip
    for (const cb of observers) cb();
    assert.equal(cameraStrip.hidden, false, '#camera-strip stays open across body class syncs');

    const droneBtn = elements.get('btn-cam-drone');
    assert.ok(droneBtn, 'drone camera button exists');
    droneBtn.click();
    assert.equal(selectedMode, 6, 'selecting a camera mode invokes onSelectCamera and closes the strip');
    assert.equal(cameraStrip.hidden, true);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWindow;
    globalThis.localStorage = prevStorage;
    globalThis.MutationObserver = prevObserver;
  }
});
