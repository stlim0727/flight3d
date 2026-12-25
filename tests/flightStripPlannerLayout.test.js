import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFlightStrip } from '../src/ui/flightStrip.js';
import { FlightUiPlanner } from '../src/ui/FlightUiPlanner.js';
import { setLanguage } from '../src/i18n/index.js';

setLanguage('en', { setItem() {} });

function createDomHarness({ innerWidth = 390, innerHeight = 844, desktop = false, singleRow = false } = {}) {
  const byId = new Map();
  const docListeners = new Map();

  class DomEl {
    constructor(tagName, ownerDocument, id = '') {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.id = id;
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.attributes = new Map();
      this.dataset = {};
      this.classes = new Set();
      this.className = '';
      this.textContent = '';
      this.hidden = false;
      this.open = false;
      this.isConnected = true;
      this.dims = { width: 120, height: 44 };
      this.clientWidth = innerWidth;
      this.clientHeight = innerHeight;
      this.style = {
        values: new Map(),
        setProperty: (k, v) => this.style.values.set(k, String(v)),
        removeProperty: k => this.style.values.delete(k),
        getPropertyValue: k => this.style.values.get(k) ?? '',
      };
      this.classList = {
        add: (...names) => names.forEach(n => this.classes.add(n)),
        remove: (...names) => names.forEach(n => this.classes.delete(n)),
        contains: name => this.classes.has(name),
        toggle: (name, force) => {
          const next = force ?? !this.classes.has(name);
          if (next) this.classes.add(name);
          else this.classes.delete(name);
          return next;
        },
      };
      if (id) byId.set(id, this);
    }
    get parentElement() { return this.parentNode; }
    set parentElement(val) { this.parentNode = val; }
    append(...nodes) {
      for (const n of nodes) if (n) this.insertBefore(n, null);
    }
    prepend(...nodes) {
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        if (nodes[i]) this.insertBefore(nodes[i], this.children[0] ?? null);
      }
    }
    insertBefore(node, ref) {
      if (node.parentNode) {
        const idx = node.parentNode.children.indexOf(node);
        if (idx !== -1) node.parentNode.children.splice(idx, 1);
      }
      node.parentNode = this;
      if (ref && this.children.includes(ref)) {
        this.children.splice(this.children.indexOf(ref), 0, node);
      } else {
        this.children.push(node);
      }
      return node;
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { this.attributes.delete(k); }
    toggleAttribute(k, force) {
      const next = force ?? !this.attributes.has(k);
      if (next) this.attributes.set(k, '');
      else this.attributes.delete(k);
      return next;
    }
    querySelector(sel) {
      if (sel === '.flight-strip-close') return this.children.find(c => c.classes.has('flight-strip-close')) ?? null;
      return null;
    }
    querySelectorAll() { return []; }
    matches() { return false; }
    focus() {}
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    getBoundingClientRect() {
      const fullW = this.style.values.get('--planner-width');
      const maxW = this.style.values.get('--planner-max-width');
      let width = fullW ? Number.parseFloat(fullW) : this.dims.width;
      if (maxW) width = Math.min(width, Number.parseFloat(maxW));
      const left = Number.parseFloat(this.style.values.get('--planner-left')) || 0;
      const top = Number.parseFloat(this.style.values.get('--planner-top')) || 0;
      return { left, top, right: left + width, bottom: top + this.dims.height, width, height: this.dims.height };
    }
    getClientRects() { return this.hidden ? [] : [this.getBoundingClientRect()]; }
  }

  const mqls = { desktop: null, singleRow: null };
  function makeMql(initial) {
    const listeners = [];
    return {
      matches: initial,
      addEventListener: (_type, fn) => listeners.push(fn),
      setMatches(next) {
        this.matches = next;
        for (const fn of listeners) fn({ matches: next });
      },
    };
  }

  const win = {
    innerWidth,
    innerHeight,
    addEventListener() {},
    removeEventListener() {},
    matchMedia(query) {
      if (query === '(min-width: 1024px)') return (mqls.desktop ??= makeMql(desktop));
      return (mqls.singleRow ??= makeMql(singleRow));
    },
    getComputedStyle: el => ({
      display: el.hidden ? 'none' : 'block',
      visibility: 'visible',
      scrollPaddingTop: '8px',
      scrollPaddingRight: '8px',
      scrollPaddingBottom: '8px',
      scrollPaddingLeft: '8px',
      getPropertyValue: () => '8px',
    }),
  };

  const doc = {
    activeElement: null,
    documentElement: null,
    body: null,
    createElement: tag => new DomEl(tag, doc),
    getElementById: id => byId.get(id) ?? null,
    addEventListener: (type, fn) => {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
  };
  doc.defaultView = win;
  doc.documentElement = new DomEl('html', doc);
  doc.body = new DomEl('body', doc);
  doc.body.nodeType = 1;

  return { doc, win, DomEl, mqls };
}

test('createFlightStrip keeps bar in hud on 2-row viewports and moves it to topBar on singleRow viewports', t => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const { doc, win, DomEl, mqls } = createDomHarness({ desktop: false, singleRow: false });
  globalThis.document = doc;
  globalThis.window = win;
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  });

  const hud = new DomEl('div', doc, 'hud-overlay');
  const topBar = new DomEl('div', doc, 'hud-top-bar');
  const topActions = new DomEl('div', doc, 'hud-top-actions');
  const bar = new DomEl('nav', doc);
  const cameraStrip = new DomEl('div', doc, 'camera-strip');
  const cameraToggle = new DomEl('button', doc, 'btn-camera-toggle');
  const more = new DomEl('div', doc, 'flight-more-panel');
  const moreButton = new DomEl('button', doc, 'open-flight-more');
  const mute = new DomEl('button', doc, 'btn-mute');
  const hudFold = new DomEl('button', doc, 'btn-hud-fold');
  const fullscreen = new DomEl('button', doc, 'btn-fullscreen');
  const apPanel = new DomEl('div', doc, 'ap-panel');

  const apToggle = new DomEl('button', doc, 'btn-ap-toggle');
  const cameraBack = new DomEl('button', doc, 'btn-camera-back');
  const povActions = new DomEl('div', doc, 'pov-actions-bar');
  const pov = new DomEl('button', doc, 'btn-cockpit-pov');
  povActions.append(pov);
  topBar.append(topActions);
  hud.append(topBar, bar, cameraBack, povActions, apToggle, more, apPanel);

  let layoutRequests = 0;
  const flightUi = { requestLayout: () => { layoutRequests += 1; } };

  const strip = createFlightStrip({
    hud, topBar, topActions, bar, cameraStrip, cameraToggle,
    more, moreButton, mute, hudFold, fullscreen, apPanel,
    onLayoutChange: () => {},
    flightUi,
  });

  doc.body.dataset.flow = 'flight';
  strip.sync();

  assert.equal(bar.parentElement, hud, '2-row portrait keeps flight-toolbar directly under hud for planner placement');
  assert.equal(cameraToggle.parentElement, bar);
  assert.ok(layoutRequests > 0);

  const beforeSingleRow = layoutRequests;
  mqls.singleRow.setMatches(true);
  assert.equal(bar.parentElement, topBar, 'single-row layout moves flight-toolbar inside topBar');
  assert.equal(cameraToggle.parentElement, topActions);
  assert.ok(layoutRequests > beforeSingleRow);

  const beforeTwoRow = layoutRequests;
  mqls.singleRow.setMatches(false);
  assert.equal(bar.parentElement, hud, 'returning to 2-row layout moves flight-toolbar back to hud');
  assert.equal(cameraToggle.parentElement, bar);
  assert.ok(layoutRequests > beforeTwoRow);
});

test('FlightUiPlanner places standalone flight-toolbar right and folded mission-pill left on Row 2', t => {
  const prevRo = globalThis.ResizeObserver;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.requestAnimationFrame = cb => { cb(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    globalThis.ResizeObserver = prevRo;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  });

  const { doc, win, DomEl } = createDomHarness({ innerWidth: 390, innerHeight: 844 });
  const host = new DomEl('div', doc, 'flight-ui');
  host.hidden = true;

  const topBar = new DomEl('div', doc, 'hud-top-bar');
  topBar.dims = { width: 374, height: 44 };
  const bar = new DomEl('nav', doc, 'flight-toolbar');
  bar.dims = { width: 152, height: 44 };
  const pill = new DomEl('button', doc, 'btn-demo-open');
  pill.dims = { width: 72, height: 44 };
  const popover = new DomEl('div', doc, 'camera-strip');
  popover.dims = { width: 296, height: 140 };
  popover.hidden = true;

  const planner = new FlightUiPlanner(host);
  planner.setElements('top-strip', [
    {
      id: 'top-bar',
      element: topBar,
      priority: 10000,
      preferredPosition: 'top-strip',
      span: 'full',
      minWidth: 44,
      minHeight: 44,
      spill: 'never',
      reservePlayfield: true,
    },
    {
      id: 'flight-toolbar',
      element: bar,
      priority: 9800,
      preferredPosition: 'top-right',
      span: 'intrinsic',
      minWidth: 44,
      minHeight: 44,
      spill: 'never',
      reservePlayfield: true,
      isVisible: el => el.parentElement !== topBar,
    },
  ]);
  planner.setElements('strip-popovers', [
    {
      id: 'camera-strip',
      element: popover,
      priority: 6000,
      preferredPosition: 'top-right',
      minWidth: 260,
      minHeight: 60,
      spill: 'never',
    },
  ]);
  planner.setElements('mission-banner', [
    {
      id: 'mission-pill',
      element: pill,
      priority: 2000,
      preferredPosition: 'top-left',
      minHeight: 36,
      spill: 'never',
    },
  ]);

  assert.equal(bar.getAttribute('data-planner-managed'), 'true');
  assert.equal(bar.style.getPropertyValue('--planner-top'), '58px');
  assert.equal(bar.style.getPropertyValue('--planner-left'), '230px');
  assert.equal(pill.style.getPropertyValue('--planner-top'), '58px');
  assert.equal(pill.style.getPropertyValue('--planner-left'), '8px');
  assert.equal(planner.getSafePlayfield().top, 108);

  // Opening a strip-popover (minWidth: 260) cannot squeeze into Row 2's 216px gap, so it drops to Row 3 cleanly.
  popover.hidden = false;
  planner.layout();
  assert.equal(popover.style.getPropertyValue('--planner-top'), '108px');
  assert.equal(pill.style.getPropertyValue('--planner-top'), '58px');
  assert.equal(pill.style.getPropertyValue('--planner-left'), '8px');

  // When flight-toolbar is too wide to share Row 2 with mission-pill, mission-pill drops cleanly to Row 3.
  popover.hidden = true;
  bar.dims = { width: 320, height: 44 };
  planner.layout();
  assert.equal(bar.style.getPropertyValue('--planner-top'), '58px');
  assert.equal(bar.style.getPropertyValue('--planner-left'), '62px');
  assert.equal(pill.style.getPropertyValue('--planner-top'), '108px');
  assert.equal(pill.style.getPropertyValue('--planner-left'), '8px');

  planner.dispose();
});

test('CSS rules style standalone flight-toolbar, preserve disabled button surface, and size compact pill intrinsically', () => {
  const stripCss = readFileSync(new URL('../src/styles/flight-strip.css', import.meta.url), 'utf8');
  const layoutCss = readFileSync(new URL('../src/styles/flight-layout.css', import.meta.url), 'utf8');

  assert.match(stripCss, /\.flight-strip-v2 \.flight-toolbar,/);
  assert.match(stripCss, /\.flight-strip-v2 \.hud-top-bar > \.flight-toolbar[^{]*\{[^}]*position:\s*static;[^}]*max-width:\s*none !important;/);
  assert.match(stripCss, /body\.flight-strip-v2 \.flight-toolbar > \.btn:disabled[^{]*\{[^}]*background:\s*var\(--flight-button-surface\) !important;/);
  assert.match(stripCss, /body\.flight-strip-v2 \.flight-toolbar > \.btn \{[^}]*flex-basis:\s*min\(var\(--strip-button-width,\s*44px\),\s*var\(--strip-button-limit,\s*44px\)\);/);
  assert.match(layoutCss, /body:is\(\.demo-active,\s*\.aircraft-controls-disabled\) \.flight-toolbar :is\(#btn-gear,\s*#btn-flaps-ret,\s*#btn-flaps-ext,\s*#btn-spoilers,\s*#btn-reverser,\s*#btn-reheat\)/);
  assert.match(layoutCss, /\.compact-ui \.demo-pill-btn \{[^}]*width:\s*auto;/);
});
