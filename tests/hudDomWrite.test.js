import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHudElementCache,
  setAttrIfChanged,
  setClassNameIfChanged,
  setCssVarIfChanged,
  setDisabledIfChanged,
  setHiddenIfChanged,
  setStylePropIfChanged,
  setTextIfChanged,
  setTitleIfChanged,
  setValueIfChanged,
  toggleClassIfChanged,
} from '../src/ui/hudDomWrite.js';
import { TouchFlightControls } from '../src/controls/TouchFlightControls.js';
import { touchLabel } from '../src/ui/FlightPanels.js';

function createCountingElement(initial = {}) {
  const attrs = new Map(Object.entries(initial.attrs ?? {}));
  const classes = new Set(initial.classes ?? []);
  const props = {
    textContent: initial.textContent ?? '',
    hidden: initial.hidden ?? false,
    disabled: initial.disabled ?? false,
    className: initial.className ?? '',
    value: initial.value ?? '',
    title: initial.title ?? '',
  };
  const counts = {
    textContent: 0,
    hidden: 0,
    disabled: 0,
    className: 0,
    value: 0,
    title: 0,
    setAttribute: 0,
    classToggle: 0,
    styleSet: 0,
    setProperty: 0,
  };
  const styleBacking = { display: '', color: '', height: '', top: '' };
  const styleVars = new Map();
  const style = new Proxy(styleBacking, {
    set(target, prop, value) {
      counts.styleSet++;
      target[prop] = value;
      return true;
    },
    get(target, prop) {
      if (prop === 'setProperty') {
        return (name, value) => {
          counts.setProperty++;
          styleVars.set(name, value);
        };
      }
      if (prop === 'getPropertyValue') {
        return name => styleVars.get(name) ?? '';
      }
      return target[prop];
    },
  });
  const el = {
    counts,
    dataset: { ...(initial.dataset ?? {}) },
    style,
    classList: {
      contains: name => classes.has(name),
      toggle: (name, force) => {
        counts.classToggle++;
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
    },
    getAttribute: name => (attrs.has(name) ? attrs.get(name) : null),
    setAttribute: (name, value) => {
      counts.setAttribute++;
      attrs.set(name, String(value));
    },
  };
  for (const key of Object.keys(props)) {
    Object.defineProperty(el, key, {
      get: () => props[key],
      set: (value) => {
        counts[key]++;
        props[key] = value;
      },
      enumerable: true,
    });
  }
  return el;
}

test('dirty-checking DOM write helpers skip redundant mutations', () => {
  const el = createCountingElement({ textContent: '120 KT', attrs: { 'aria-pressed': 'false' } });

  assert.equal(setTextIfChanged(el, '120 KT'), false);
  assert.equal(el.counts.textContent, 0);
  assert.equal(setTextIfChanged(el, '121 KT'), true);
  assert.equal(setTextIfChanged(el, '121 KT'), false);
  assert.equal(el.counts.textContent, 1);

  assert.equal(setAttrIfChanged(el, 'aria-pressed', 'false'), false);
  assert.equal(el.counts.setAttribute, 0);
  assert.equal(setAttrIfChanged(el, 'aria-pressed', true), true);
  assert.equal(setAttrIfChanged(el, 'aria-pressed', 'true'), false);
  assert.equal(el.counts.setAttribute, 1);

  assert.equal(setHiddenIfChanged(el, false), false);
  assert.equal(setHiddenIfChanged(el, true), true);
  assert.equal(setHiddenIfChanged(el, true), false);
  assert.equal(el.counts.hidden, 1);

  assert.equal(setDisabledIfChanged(el, false), false);
  assert.equal(setDisabledIfChanged(el, true), true);
  assert.equal(setDisabledIfChanged(el, true), false);
  assert.equal(el.counts.disabled, 1);

  assert.equal(setClassNameIfChanged(el, ''), false);
  assert.equal(setClassNameIfChanged(el, 'hud-val'), true);
  assert.equal(setClassNameIfChanged(el, 'hud-val'), false);
  assert.equal(el.counts.className, 1);

  assert.equal(toggleClassIfChanged(el, 'active', false), false);
  assert.equal(toggleClassIfChanged(el, 'active', true), true);
  assert.equal(toggleClassIfChanged(el, 'active', true), false);
  assert.equal(el.counts.classToggle, 1);

  assert.equal(setStylePropIfChanged(el, 'color', '#ff5555'), true);
  assert.equal(setStylePropIfChanged(el, 'color', '#ff5555'), false);
  assert.equal(el.counts.styleSet, 1);

  const cssCache = new Map();
  assert.equal(setCssVarIfChanged(el, '--tunnel-inner', '50.0%', cssCache), true);
  assert.equal(setCssVarIfChanged(el, '--tunnel-inner', '50.0%', cssCache), false);
  assert.equal(setCssVarIfChanged(el, '--tunnel-inner', '45.0%', cssCache), true);
  assert.equal(el.counts.setProperty, 2);

  assert.equal(setValueIfChanged(el, '1'), true);
  assert.equal(setValueIfChanged(el, 1), false);
  assert.equal(el.counts.value, 1);

  assert.equal(setTitleIfChanged(el, 'ICN'), true);
  assert.equal(setTitleIfChanged(el, 'ICN'), false);
  assert.equal(el.counts.title, 1);
});

test('createHudElementCache caches hits and refreshes on disconnect or document swap', () => {
  let lookups = 0;
  let currentEl = { id: 'hud-ias', isConnected: true };
  let doc = {
    getElementById: (id) => {
      lookups++;
      return id === 'hud-ias' ? currentEl : null;
    },
  };
  const cache = createHudElementCache(() => doc);
  assert.equal(cache.get('hud-ias'), currentEl);
  assert.equal(cache.get('hud-ias'), currentEl);
  assert.equal(lookups, 1);

  currentEl.isConnected = false;
  const replacement = { id: 'hud-ias', isConnected: true };
  currentEl = replacement;
  assert.equal(cache.get('hud-ias'), replacement);
  assert.equal(lookups, 2);

  const otherDocEl = { id: 'hud-ias', isConnected: true };
  doc = {
    getElementById: (id) => {
      lookups++;
      return id === 'hud-ias' ? otherDocEl : null;
    },
  };
  assert.equal(cache.get('hud-ias'), otherDocEl);
  assert.equal(lookups, 3);
});

test('TouchFlightControls.setCombatVisible only requests layout when state changes', () => {
  let layoutCalls = 0;
  const fireBtn = createCountingElement({ hidden: false, dataset: { i18n: 'weapons.fire' } });
  const gunBtn = createCountingElement({ hidden: false });
  const targetBtn = createCountingElement({ hidden: false });
  const instance = Object.create(TouchFlightControls.prototype);
  instance.fireBtn = fireBtn;
  instance.gunBtn = gunBtn;
  instance.targetBtn = targetBtn;
  instance.controls = { setGunTrigger() {} };
  instance.flightUi = { requestLayout: () => { layoutCalls++; } };

  instance.setCombatVisible(true, { hasMissiles: true, hasGuns: true });
  instance.setCombatVisible(true, { hasMissiles: true, hasGuns: true });
  instance.setCombatVisible(true, { hasMissiles: true, hasGuns: true });
  assert.equal(layoutCalls, 0);
  assert.equal(fireBtn.counts.hidden, 0);
  assert.equal(gunBtn.counts.hidden, 0);
  assert.equal(targetBtn.counts.hidden, 0);

  instance.setCombatVisible(false, { hasMissiles: true, hasGuns: true });
  assert.equal(layoutCalls, 1);
  instance.setCombatVisible(false, { hasMissiles: true, hasGuns: true });
  assert.equal(layoutCalls, 1);
});

test('TouchFlightControls.updateUI skips redundant throttle style and text writes', () => {
  const throttleFill = createCountingElement();
  const throttleThumb = createCountingElement();
  const throttleReadout = createCountingElement();
  const instance = Object.create(TouchFlightControls.prototype);
  instance.throttleActive = false;
  instance.controls = { throttle: 0.5 };
  instance.throttleFill = throttleFill;
  instance.throttleThumb = throttleThumb;
  instance.throttleReadout = throttleReadout;

  instance.updateUI();
  instance.updateUI();
  instance.updateUI();
  assert.equal(throttleFill.counts.styleSet, 1);
  assert.equal(throttleThumb.counts.styleSet, 1);
  assert.equal(throttleReadout.counts.textContent, 1);
  assert.equal(throttleFill.style.height, '50%');
  assert.equal(throttleThumb.style.top, '50%');
  assert.equal(throttleReadout.textContent, '50%');

  instance.controls.throttle = 0.75;
  instance.updateUI();
  instance.updateUI();
  assert.equal(throttleFill.counts.styleSet, 2);
  assert.equal(throttleThumb.counts.styleSet, 2);
  assert.equal(throttleReadout.counts.textContent, 2);
  assert.equal(throttleFill.style.height, '75%');
  assert.equal(throttleThumb.style.top, '25%');
  assert.equal(throttleReadout.textContent, '75%');
});

test('touchLabel caches matchMedia queries instead of re-evaluating on every frame', () => {
  const prevWin = globalThis.window;
  let queries = 0;
  let listener = null;
  let matches = false;
  globalThis.window = {
    matchMedia(query) {
      queries++;
      assert.equal(query, '(pointer: coarse)');
      return {
        get matches() { return matches; },
        addEventListener(type, fn) { if (type === 'change') listener = fn; },
      };
    },
  };
  try {
    assert.equal(touchLabel('Cockpit [1]'), 'Cockpit [1]');
    assert.equal(touchLabel('Chase [2]'), 'Chase [2]');
    assert.equal(touchLabel('Drone [7]'), 'Drone [7]');
    assert.equal(queries, 1, 'repeated touchLabel calls should reuse cached MediaQueryList');

    matches = true;
    listener?.({ matches: true });
    assert.equal(touchLabel('Cockpit [1]'), 'Cockpit');
    assert.equal(queries, 1);
  } finally {
    globalThis.window = prevWin;
  }
});
