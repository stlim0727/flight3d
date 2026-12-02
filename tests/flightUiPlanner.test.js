import test from 'node:test';
import assert from 'node:assert/strict';
import { assignPanelPositions, planDockedPanels, planFlightUi, FlightUiPlanner } from '../src/ui/FlightUiPlanner.js';
import { expandMissionDialogue, missionDialoguePanel, showMissionDialogue } from '../src/ui/missionDialogue.js';
import { getLanguage, setLanguage, t } from '../src/i18n/index.js';

const notes = { id: 'notes', minWidth: 180 };
const targets = { id: 'targets', priority: 10, minWidth: 220 };
const map = { id: 'map', priority: 5, minWidth: 300 };
const panels = [notes, targets, map];

test('the shared dock prioritizes panels on desktop, portrait and short landscape', () => {
  assert.deepEqual(planFlightUi(panels, { width: 760, height: 180 }), {
    visible: [targets, map, notes], collapsed: [], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi(panels, { width: 414, height: 180 }), {
    visible: [targets, notes], collapsed: [map], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi(panels, { width: 560, height: 108 }), {
    visible: [], collapsed: [targets, map, notes], disclosureBeside: false,
  });
});

test('a short dock can fit a single card without reserving a disclosure', () => {
  assert.deepEqual(planFlightUi([targets], { width: 220, height: 104 }), {
    visible: [targets], collapsed: [], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi([targets], { width: 219, height: 180 }), {
    visible: [], collapsed: [targets], disclosureBeside: false,
  });
});

test('essential panels take the first slot even with a lower numeric priority', () => {
  const essential = { ...notes, essential: true, priority: -1 };
  assert.deepEqual(planFlightUi([targets, essential], { width: 375, height: 180 }), {
    visible: [essential], collapsed: [targets], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi([targets, essential], { width: 560, height: 90 }), {
    visible: [essential], collapsed: [targets], disclosureBeside: true,
  });
  assert.deepEqual(planFlightUi([targets, essential], { width: 320, height: 120 }), {
    visible: [essential], collapsed: [targets], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi([essential], { width: 220, height: 90 }), {
    visible: [essential], collapsed: [], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi([targets, essential], { width: 320, height: 90 }), {
    visible: [], collapsed: [essential, targets], disclosureBeside: false,
  });
});

test('preferredPosition and priority assign each card a lane and stack index', () => {
  const center = { id: 'center', preferredPosition: 'top-center', priority: 10, minWidth: 240 };
  const right = { id: 'right', preferredPosition: 'top-right', priority: 20, minWidth: 200 };
  const left = { id: 'left', preferredPosition: 'top-left', priority: 30, minWidth: 200 };
  const positions = assignPanelPositions([center, right, left], { width: 1000 });
  assert.deepEqual(Object.fromEntries(
    Object.entries(positions).map(([position, entries]) => [position, entries.map(entry => entry.panel.id)]),
  ), {
    'top-center': ['center'],
    'top-left': ['left'],
    'top-right': ['right'],
  });
  assert.deepEqual(positions['top-center'][0].stackIndex, 0);
});

test('numeric priority wins across docked lanes under width pressure', () => {
  const left = { ...notes, preferredPosition: 'top-left' };
  const right = { ...targets, preferredPosition: 'top-right' };
  assert.deepEqual(planFlightUi([left, right], { width: 300, height: 180 }).visible, [right]);
});

test('lane assignment falls back to a lane with enough room', () => {
  const first = { ...targets, preferredPosition: 'top-center' };
  const second = { ...map, preferredPosition: 'top-center' };
  const positions = assignPanelPositions([first, second], { width: 400 });
  assert.deepEqual(positions['top-center'], [{ panel: first, stackIndex: 0 }]);
  assert.deepEqual(positions['top-left'], [{ panel: second, stackIndex: 1 }]);
});

test('cards in different lanes stack when their horizontal bounds intersect', () => {
  const center = { ...targets, minWidth: 240, preferredPosition: 'top-center' };
  const right = { ...map, minWidth: 480, preferredPosition: 'top-right' };
  const positions = assignPanelPositions([center, right], { width: 760 });
  assert.deepEqual(positions['top-center'], [{ panel: center, stackIndex: 0 }]);
  assert.deepEqual(positions['top-right'], [{ panel: right, stackIndex: 1 }]);
});

test('ignored dock panels do not consume dock width but still keep their position', () => {
  const guide = { id: 'guide', ignoreDock: true, preferredPosition: 'top-center', minWidth: 480 };
  const right = { id: 'targets', priority: 10, minWidth: 180, preferredPosition: 'top-right' };
  const entries = [guide, right].map(panel => ({ id: panel.id, panel, ...panel }));
  const plan = planDockedPanels(entries, { width: 220, height: 180 }, true);
  assert.deepEqual(plan.visible.map(entry => entry.id), ['guide', 'targets']);
  assert.deepEqual(plan.collapsed, []);
});

function createDomStub() {
  class StubElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toLowerCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.attributes = new Map();
      this.className = '';
      this.classList = {
        add: name => { this.className += ` ${name}`; },
        contains: name => this.className.split(/\s+/).includes(name),
      };
      this.textContent = '';
      this.hidden = false;
      this.open = false;
      this.tabIndex = 0;
      this.isContentEditable = false;
      this.isConnected = true;
      this.clientWidth = 760;
      this.clientHeight = 180;
      this.style = {
        values: new Map(),
        setProperty: (name, value) => this.style.values.set(name, value),
        removeProperty: name => this.style.values.delete(name),
      };
    }

    append(...nodes) {
      for (const node of nodes) this.insertBefore(node, null);
    }

    insertBefore(node, referenceNode) {
      if (node.parentNode) {
        const prevIndex = node.parentNode.children.indexOf(node);
        if (prevIndex !== -1) node.parentNode.children.splice(prevIndex, 1);
      }
      node.parentNode = this;
      if (referenceNode && this.children.includes(referenceNode)) {
        this.children.splice(this.children.indexOf(referenceNode), 0, node);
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
      let current = node;
      while (current) {
        if (current === this) return true;
        current = current.parentNode;
      }
      return false;
    }

    closest(selector) {
      const tags = selector.split(',').map(part => part.trim().split('[')[0]);
      let current = this;
      while (current) {
        if (tags.some(tag => tag.startsWith('.')
          ? current.classList.contains(tag.slice(1)) : tag === current.tagName)) return current;
        current = current.parentNode;
      }
      return null;
    }

    toggleAttribute(name, force) {
      const present = force ?? !this.attributes.has(name);
      if (present) this.attributes.set(name, '');
      else this.attributes.delete(name);
      return present;
    }

    focus() {
      this.ownerDocument.activeElement = this;
    }

    addEventListener(type, listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(listener);
      this.listeners.set(type, list);
    }

    dispatchEvent(event) {
      for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    }
  }

  const doc = {
    activeElement: null,
    createElement(tagName) {
      return new StubElement(tagName, doc);
    },
  };
  const host = doc.createElement('div');
  return { doc, host };
}

test('FlightUiPlanner releases localized bindings on card replacement, owner clear, and render error', () => {
  const PreviousResizeObserver = globalThis.ResizeObserver;
  const previousLanguage = getLanguage();
  const storage = { setItem() {} };
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };

  try {
    setLanguage('ko', storage);
    const { host } = createDomStub();
    const planner = new FlightUiPlanner(host);

    let firstTitleCalls = 0;
    let firstTextCalls = 0;
    const firstPanel = {
      id: 'tour-targets',
      title: () => {
        firstTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      text: () => {
        firstTextCalls += 1;
        return t('demo.sihwa.target.ias', { value: 180 });
      },
    };

    planner.setPanels('demo', [firstPanel]);
    assert.equal(firstTitleCalls, 1);
    assert.equal(firstTextCalls, 1);

    // Reusing the same descriptor object preserves card state and bindings.
    planner.setPanels('demo', [firstPanel]);
    setLanguage('en', storage);
    assert.equal(firstTitleCalls, 2);
    assert.equal(firstTextCalls, 2);

    // Replacing the panel with a new descriptor unbinds the previous card's callbacks.
    let secondTitleCalls = 0;
    let secondTextCalls = 0;
    planner.setPanels('demo', [{
      id: 'tour-targets',
      title: () => {
        secondTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      text: () => {
        secondTextCalls += 1;
        return t('demo.sihwa.target.altitude', { value: 600 });
      },
    }]);
    setLanguage('ko', storage);
    assert.equal(firstTitleCalls, 2);
    assert.equal(firstTextCalls, 2);
    assert.equal(secondTitleCalls, 2);
    assert.equal(secondTextCalls, 2);

    // Clearing the owner unbinds the remaining card's callbacks.
    planner.setPanels('demo');
    setLanguage('en', storage);
    assert.equal(secondTitleCalls, 2);
    assert.equal(secondTextCalls, 2);

    // Rollback unbinds title if render throws before entry registration.
    let failingTitleCalls = 0;
    assert.throws(() => planner.setPanels('demo', [{
      id: 'broken',
      title: () => {
        failingTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      render() {
        throw new Error('render failed');
      },
    }]), /render failed/);
    setLanguage('ko', storage);
    assert.equal(failingTitleCalls, 1);
  } finally {
    globalThis.ResizeObserver = PreviousResizeObserver;
    setLanguage(previousLanguage, storage);
  }
});

test('FlightUiPlanner ignores non-function panel.render and limits keydown propagation to disclosure/inputs', () => {
  const PreviousResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };

  try {
    const { doc, host } = createDomStub();
    const planner = new FlightUiPlanner(host);

    // Defense in depth: a truthy non-function render value falls back to plain text safely.
    planner.setPanels('addon-scenario', [{ id: 'safe', title: 'Safe', text: 'Plain text', render: true }]);
    assert.equal(planner.row.children[0].children[1].textContent, 'Plain text');

    const input = doc.createElement('input');
    const dispatchKey = (target, key) => {
      let stopped = false;
      host.dispatchEvent({
        type: 'keydown',
        key,
        target,
        stopPropagation() { stopped = true; },
      });
      return stopped;
    };

    assert.equal(dispatchKey(planner.summary, 'g'), false);
    assert.equal(dispatchKey(planner.summary, 'Enter'), true);
    assert.equal(dispatchKey(planner.summary, ' '), true);
    assert.equal(dispatchKey(planner.summary, 'Escape'), false);
    assert.equal(dispatchKey(input, 'g'), true);
    assert.equal(dispatchKey(input, 'Escape'), false);
  } finally {
    globalThis.ResizeObserver = PreviousResizeObserver;
  }
});

test('FlightUiPlanner rolls back all staged entries when a later panel throws', () => {
  const PreviousResizeObserver = globalThis.ResizeObserver;
  const previousLanguage = getLanguage();
  const storage = { setItem() {} };
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };

  try {
    setLanguage('ko', storage);
    const { host } = createDomStub();
    const planner = new FlightUiPlanner(host);

    let keptTitleCalls = 0;
    let keptCleanedUp = false;
    const kept = {
      id: 'kept',
      title: () => {
        keptTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      render() {
        return () => { keptCleanedUp = true; };
      },
    };
    planner.setPanels('demo', [kept]);
    assert.equal(keptTitleCalls, 1);

    let stagedTitleCalls = 0;
    let stagedCleanedUp = false;
    const stagedPanel = {
      id: 'staged',
      title: () => {
        stagedTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      render() {
        return () => { stagedCleanedUp = true; };
      },
    };
    let failingTitleCalls = 0;
    const failingPanel = {
      id: 'failing',
      title: () => {
        failingTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      render() {
        throw new Error('second render failed');
      },
    };

    assert.throws(() => planner.setPanels('demo', [kept, stagedPanel, failingPanel]), /second render failed/);
    assert.equal(stagedCleanedUp, true);
    assert.equal(keptCleanedUp, false);

    setLanguage('en', storage);
    assert.equal(keptTitleCalls, 2);
    assert.equal(stagedTitleCalls, 1);
    assert.equal(failingTitleCalls, 1);

    // Also rolls back earlier staged entries when a later panel's title() throws.
    let earlyTitleCalls = 0;
    let earlyCleanedUp = false;
    const earlyStaged = {
      id: 'early',
      title: () => {
        earlyTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      render() {
        return () => { earlyCleanedUp = true; };
      },
    };
    const throwingTitle = {
      id: 'bad-title',
      title() {
        throw new Error('title boom');
      },
    };

    assert.throws(() => planner.setPanels('demo', [kept, earlyStaged, throwingTitle]), /title boom/);
    assert.equal(earlyCleanedUp, true);
    assert.equal(keptCleanedUp, false);

    setLanguage('ko', storage);
    assert.equal(keptTitleCalls, 3);
    assert.equal(earlyTitleCalls, 1);
  } finally {
    globalThis.ResizeObserver = PreviousResizeObserver;
    setLanguage(previousLanguage, storage);
  }
});

test('FlightUiPlanner finishes teardown and owner cleanup when a panel cleanup throws', () => {
  const PreviousResizeObserver = globalThis.ResizeObserver;
  const previousConsoleError = console.error;
  const previousLanguage = getLanguage();
  const storage = { setItem() {} };
  const loggedErrors = [];
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  console.error = (...args) => {
    loggedErrors.push(args);
  };

  try {
    setLanguage('ko', storage);
    const { host } = createDomStub();
    const planner = new FlightUiPlanner(host);

    let throwingTitleCalls = 0;
    let siblingTitleCalls = 0;
    let siblingCleanedUp = false;
    const throwingPanel = {
      id: 'throwing',
      title: () => {
        throwingTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      render() {
        return () => { throw new Error('cleanup boom'); };
      },
    };
    const siblingPanel = {
      id: 'sibling',
      title: () => {
        siblingTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      render() {
        return () => { siblingCleanedUp = true; };
      },
    };

    planner.setPanels('demo', [throwingPanel, siblingPanel]);
    assert.equal(throwingTitleCalls, 1);
    assert.equal(siblingTitleCalls, 1);

    planner.setPanels('demo');
    assert.equal(loggedErrors.length, 1);
    assert.equal(siblingCleanedUp, true);
    assert.equal(planner.owners.size, 0);
    assert.equal(host.hidden, true);
    assert.equal(planner.row.children.length, 0);
    assert.equal(planner.overflow.children.length, 0);

    setLanguage('en', storage);
    assert.equal(throwingTitleCalls, 1);
    assert.equal(siblingTitleCalls, 1);
  } finally {
    console.error = previousConsoleError;
    globalThis.ResizeObserver = PreviousResizeObserver;
    setLanguage(previousLanguage, storage);
  }
});


test('mission and demo registration preserve the expanded banner and apply its card placement', t => {
  const previousResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { observe() {} };
  t.after(() => { globalThis.ResizeObserver = previousResizeObserver; });
  const { doc, host } = createDomStub();
  const planner = new FlightUiPlanner(host);
  const elements = { bannerEl: doc.createElement('div') };
  const rightPanel = { id: 'right-panel', preferredPosition: 'top-right', minWidth: 220 };
  planner.setPanels('other-owner', [rightPanel]);

  for (const show of [showMissionDialogue, expandMissionDialogue]) {
    show(elements);
    elements.flightUi = planner;
    planner.setPanels('mission-banner', [missionDialoguePanel(elements)]);
    const [bannerCard, rightCard] = planner.row.children;
    assert.equal(elements.bannerEl.style.display, 'flex');
    assert.equal(bannerCard.contains(elements.bannerEl), true);
    assert.equal(bannerCard.classList.contains('mission-banner-card'), true);
    assert.equal(bannerCard.style.values.get('--flight-ui-position'), 'top-center');
    assert.equal(bannerCard.style.values.get('--flight-ui-stack-index'), '0');
    assert.equal(rightCard.style.values.get('--flight-ui-position'), 'top-right');
  }

  const rightCard = planner.owners.get('other-owner').values().next().value.card;
  const bannerCard = planner.owners.get('mission-banner').values().next().value.card;
  host.clientWidth = 300;
  planner.layout();
  assert.ok(planner.row.contains(bannerCard), `banner card not in row: row=${planner.row.children.length}, overflow=${planner.overflow.children.length}`);
  assert.ok(rightCard.parentNode === planner.row || rightCard.parentNode === planner.overflow);
});

test('the dock reuses free lanes and moves cards that cannot fit one row to disclosure', t => {
  const previousResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { observe() {} };
  t.after(() => { globalThis.ResizeObserver = previousResizeObserver; });
  const { host } = createDomStub();
  const planner = new FlightUiPlanner(host);
  const leftCards = ['first', 'second', 'third'].map(id => ({
    id, minWidth: 160, preferredPosition: 'top-left',
  }));
  planner.setPanels('demo', leftCards);
  assert.deepEqual(planner.row.children.map(card => card.style.values.get('--flight-ui-position')),
    ['top-left', 'top-center', 'top-right']);
  assert.equal(planner.disclosure.hidden, true);

  planner.setPanels('demo', [
    { id: 'center', minWidth: 240, preferredPosition: 'top-center', priority: 1 },
    { id: 'wide', minWidth: 480, preferredPosition: 'top-right' },
  ]);
  assert.equal(planner.row.children.length, 1);
  assert.equal(planner.overflow.children.length, 1);
  assert.equal(planner.disclosure.hidden, false);
});


test('viewport planner orchestrates registered elements and cards blindly with isActive and dynamic minWidth', async t => {
  const { readFileSync } = await import('node:fs');
  const previousResizeObserver = globalThis.ResizeObserver;
  const previousRaf = globalThis.requestAnimationFrame;
  const previousCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.requestAnimationFrame = cb => { cb(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    globalThis.ResizeObserver = previousResizeObserver;
    globalThis.requestAnimationFrame = previousRaf;
    globalThis.cancelAnimationFrame = previousCancelRaf;
  });

  // Verify zero element IDs or UI feature class references leaked into solver or planner.
  const plannerSrc = readFileSync(new URL('../src/ui/FlightUiPlanner.js', import.meta.url), 'utf8');
  const solverSrc = readFileSync(new URL('../src/ui/flightUiLayoutSolver.js', import.meta.url), 'utf8');
  assert.equal(
    /hud-|touch-|replay-panel|spectator|demo-banner|pov-|ap-panel|flight-toolbar|pilot-arena|valley-|diagnostics|render-trials|dev-live|mp-room|map-attribution|head-tracking|voice-challenge|audio-start|toast|shadow-demo|menu-toggle|squadron-spectating/.test(plannerSrc + solverSrc),
    false,
    'planner and solver must remain element-blind',
  );

  function makeViewportDom({ innerWidth = 1280, innerHeight = 720, active = true } = {}) {
    class VpEl {
      constructor(tagName, ownerDocument, dims = { width: 120, height: 40 }) {
        this.tagName = tagName.toLowerCase();
        this.ownerDocument = ownerDocument;
        this.children = [];
        this.parentNode = null;
        this.listeners = new Map();
        this.attributes = new Map();
        this.className = '';
        this.classList = {
          add: name => { this.className += ` ${name}`; },
          contains: name => this.className.split(/\s+/).includes(name),
        };
        this.hidden = false;
        this.open = false;
        this.isConnected = true;
        this.dims = dims;
        this.clientWidth = innerWidth;
        this.clientHeight = innerHeight;
        this.style = {
          values: new Map(),
          setProperty: (k, v) => this.style.values.set(k, v),
          removeProperty: k => this.style.values.delete(k),
          getPropertyValue: k => this.style.values.get(k) ?? '',
        };
      }
      append(...nodes) { for (const n of nodes) this.insertBefore(n, null); }
      insertBefore(node, ref) {
        if (node.parentNode) {
          const i = node.parentNode.children.indexOf(node);
          if (i !== -1) node.parentNode.children.splice(i, 1);
        }
        node.parentNode = this;
        if (ref && this.children.includes(ref)) this.children.splice(this.children.indexOf(ref), 0, node);
        else this.children.push(node);
        return node;
      }
      remove() {
        if (!this.parentNode) return;
        const i = this.parentNode.children.indexOf(this);
        if (i !== -1) this.parentNode.children.splice(i, 1);
        this.parentNode = null;
      }
      contains(node) {
        let cur = node;
        while (cur) { if (cur === this) return true; cur = cur.parentNode; }
        return false;
      }
      setAttribute(k, v) { this.attributes.set(k, String(v)); }
      getAttribute(k) { return this.attributes.get(k) ?? null; }
      removeAttribute(k) { this.attributes.delete(k); }
      toggleAttribute(k, force) {
        const next = force ?? !this.attributes.has(k);
        if (next) this.attributes.set(k, ''); else this.attributes.delete(k);
        return next;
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
      focus() {}
      addEventListener(type, fn) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      dispatchEvent(ev) { for (const fn of this.listeners.get(ev.type) ?? []) fn(ev); }
    }

    const win = {
      innerWidth,
      innerHeight,
      addEventListener() {},
      removeEventListener() {},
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
      createElement: tag => new VpEl(tag, doc),
    };
    doc.documentElement = new VpEl('html', doc);
    doc.body = new VpEl('body', doc);
    doc.defaultView = win;
    const host = new VpEl('div', doc);
    host.hidden = true;
    const makeManagedEl = (width, height) => new VpEl('div', doc, { width, height });
    return { win, doc, host, makeManagedEl, isActive: () => active, setActive: next => { active = next; } };
  }

  const env = makeViewportDom({ innerWidth: 1000, innerHeight: 700, active: true });
  const planner = new FlightUiPlanner(env.host, { isActive: env.isActive });

  // Register managed elements even while host.hidden === true (no dynamic cards yet).
  const topEl = env.makeManagedEl(984, 44);
  const rightEl = env.makeManagedEl(200, 120);
  const bottomEl = env.makeManagedEl(180, 48);
  const rightPos = () => rightEl.style.values.get('--planner-top');

  let rightSpanWidth = 300;
  let dynamicPanelMinW = 300;
  planner.setElements('strip', [{
    id: 'strip',
    element: topEl,
    priority: 10000,
    preferredPosition: 'top-strip',
    span: 'full',
    minWidth: 44,
    minHeight: 44,
    spill: 'never',
    reservePlayfield: true,
  }]);
  planner.setElements('widget', [{
    id: 'box',
    element: rightEl,
    priority: 5000,
    preferredPosition: 'top-right',
    minWidth: 150,
    minHeight: 80,
    spill: 'never',
  }]);
  planner.setElements('bottom-bar', [{
    id: 'bottom-center',
    element: bottomEl,
    priority: 9400,
    preferredPosition: 'bottom-center',
    minWidth: 120,
    minHeight: 36,
    spill: 'never',
    reservePlayfield: true,
  }]);

  assert.equal(env.host.hidden, true);
  assert.equal(topEl.getAttribute('data-planner-managed'), 'true');
  assert.equal(topEl.getAttribute('data-planner-span'), 'full');
  assert.equal(topEl.style.values.get('--planner-width'), '984px');
  assert.equal(rightEl.getAttribute('data-planner-managed'), 'true');
  assert.equal(rightPos(), '58px');
  assert.equal(bottomEl.getAttribute('data-planner-edge'), 'bottom');
  assert.equal(bottomEl.style.values.get('--planner-bottom'), '8px');
  assert.equal(env.doc.documentElement.style.values.get('--flight-safe-top'), '58px');

  // Dynamic card with function minWidth updates cleanly.
  planner.setPanels('dyn', [{
    id: 'dyn-card',
    preferredPosition: 'top-left',
    priority: 4000,
    minWidth: () => dynamicPanelMinW,
    render: () => {},
  }]);
  const dynCard = planner.owners.get('dyn').values().next().value.card;
  assert.equal(dynCard.getAttribute('data-planner-card'), 'true');
  assert.equal(dynCard.style.values.get('--flight-ui-width'), '300px');

  dynamicPanelMinW = 44;
  planner.layout();
  assert.equal(dynCard.style.values.get('--flight-ui-width'), '44px');

  // Sticky clipping clears on viewport growth & inactive state cleans all placements.
  env.win.innerWidth = 320;
  planner.layout();
  assert.equal(topEl.style.values.get('--planner-width'), '304px');
  env.win.innerWidth = 1280;
  planner.layout();
  assert.equal(topEl.style.values.get('--planner-width'), '1264px');

  // Calling ResizeObserver-flagged layout converges without runaway streak.
  planner._roStreak = 0;
  planner.requestLayout({ fromResizeObserver: true });
  assert.equal(planner._roStreak, 0);

  env.setActive(false);
  planner.layout();
  assert.equal(topEl.getAttribute('data-planner-managed'), null);
  assert.equal(bottomEl.getAttribute('data-planner-edge'), null);
  assert.equal(bottomEl.style.values.get('--planner-bottom'), undefined);
  assert.equal(dynCard.getAttribute('data-planner-card'), null);
  assert.deepEqual(planner.getSafePlayfield(), { top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 });
  assert.equal(env.doc.documentElement.style.values.get('--flight-safe-top'), undefined);
  assert.equal(env.doc.documentElement.style.values.get('--flight-panels-top'), undefined);

  // Returning to active flight mode republishes safe playfield bounds cleanly.
  env.setActive(true);
  planner.layout();
  assert.equal(env.doc.documentElement.style.values.get('--flight-safe-top'), '58px');
  assert.equal(env.doc.documentElement.style.values.get('--flight-panels-top'), '58px');
  assert.equal(planner.getSafePlayfield().top, 58);

  assert.equal(rightSpanWidth > 0, true);
  planner.dispose();
});


test('non-urgent in-flight UI surfaces use default --flight-control-surface transparency while urgent warnings stay opaque', async () => {
  const { readFileSync } = await import('node:fs');
  const read = rel => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

  const filesUsingDefaultSurface = [
    'src/styles/flight-layout.css',
    'src/styles/flight-strip.css',
    'src/styles/hud-and-modals.css',
    'src/styles/replay.css',
    'src/styles/diagnostics-and-crash.css',
    'src/styles/lobby-and-overlays.css',
    'src/styles/multiplayer.css',
    'src/styles/pilot-arena.css',
    'src/cameras/HeadTrackingUi.js',
  ];
  for (const file of filesUsingDefaultSurface) {
    assert.match(read(file), /var\(--flight-control-surface/, `${file} must reference --flight-control-surface`);
  }

  const flightLayoutCss = read('src/styles/flight-layout.css');
  const hudCss = read('src/styles/hud-and-modals.css');
  assert.match(flightLayoutCss, /\.flight-warning\s*\{[^}]*rgba\(10,\s*22,\s*36,\s*\.95\)/);
  assert.match(hudCss, /\.stall-banner\s*\{[^}]*rgba\(220,\s*38,\s*38,\s*0\.92\)/);
});


test('ResizeObserver tracking reconciles monotonic resizes and halts synchronous oscillation cycles', async t => {
  const previousResizeObserver = globalThis.ResizeObserver;
  const previousRaf = globalThis.requestAnimationFrame;
  const previousCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.requestAnimationFrame = cb => { cb(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    globalThis.ResizeObserver = previousResizeObserver;
    globalThis.requestAnimationFrame = previousRaf;
    globalThis.cancelAnimationFrame = previousCancelRaf;
  });

  let clock = 1000;
  let width = 120;
  let height = 40;
  const { doc, host } = createDomStub();
  const win = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      scrollPaddingTop: '8px',
      scrollPaddingRight: '8px',
      scrollPaddingBottom: '8px',
      scrollPaddingLeft: '8px',
      getPropertyValue: () => '8px',
    }),
  };
  doc.defaultView = win;
  doc.body = doc.createElement('body');
  doc.documentElement = doc.createElement('html');
  host.hidden = true;

  const el = doc.createElement('div');
  el.setAttribute = (k, v) => el.attributes.set(k, String(v));
  el.getAttribute = k => el.attributes.get(k) ?? null;
  el.removeAttribute = k => el.attributes.delete(k);
  el.style.getPropertyValue = k => el.style.values.get(k) ?? '';
  el.getBoundingClientRect = () => ({ left: 0, top: 0, right: width, bottom: height, width, height });
  el.getClientRects = () => [{ width, height }];
  doc.documentElement.setAttribute = () => {};
  doc.body.nodeType = 1;

  const planner = new FlightUiPlanner(host, { now: () => clock });
  planner.setElements('widget', [{
    id: 'box',
    element: el,
    priority: 100,
    preferredPosition: 'top-right',
    minWidth: 80,
    minHeight: 32,
    spill: 'never',
  }]);

  // Independent content resizes spaced > 120ms apart (6 times in a row) all apply without dropping.
  for (let i = 1; i <= 6; i += 1) {
    clock += 200;
    width = 120 + i * 20;
    planner.requestLayout({ fromResizeObserver: true });
    assert.equal(el.style.values.get('--planner-left'), `${1192 - width}px`);
  }

  // Continuous 70-step rapid monotonic resizes within 120ms all reconcile (LRU caps _roSeenStates at 64 without dropping).
  clock += 200;
  for (let i = 1; i <= 70; i += 1) {
    clock += 1;
    width = 200 + i * 2;
    planner.requestLayout({ fromResizeObserver: true });
    assert.equal(el.style.values.get('--planner-left'), `${1192 - width}px`);
  }
  assert.equal(planner._roSeenStates.size, 64);

  // Start a clean cycle check: a single transient bounce (420 -> 280 -> 420) reconciles,
  // while a repeating oscillation (420 -> 280 -> 420 -> 280 -> 420) halts cleanly on the 3rd visit.
  clock += 200;
  width = 420;
  planner.requestLayout({ fromResizeObserver: true });
  assert.equal(el.style.values.get('--planner-left'), `${1192 - 420}px`);

  clock += 10;
  width = 280;
  planner.requestLayout({ fromResizeObserver: true });
  assert.equal(el.style.values.get('--planner-left'), `${1192 - 280}px`);

  clock += 10;
  width = 420;
  planner.requestLayout({ fromResizeObserver: true });
  assert.equal(el.style.values.get('--planner-left'), `${1192 - 420}px`);

  clock += 10;
  width = 280;
  planner.requestLayout({ fromResizeObserver: true });
  assert.equal(el.style.values.get('--planner-left'), `${1192 - 280}px`);

  clock += 10;
  width = 420;
  planner.requestLayout({ fromResizeObserver: true });
  assert.equal(el.style.values.get('--planner-left'), `${1192 - 280}px`);

  // Once the burst window expires (> 120ms), returning to 420 reconciles cleanly.
  clock += 200;
  planner.requestLayout({ fromResizeObserver: true });
  assert.equal(el.style.values.get('--planner-left'), `${1192 - 420}px`);
  planner.dispose();
});


test('async rAF resets ResizeObserver tracking after one quiet frame, reconciles monotonic resizes, and halts oscillation cycles', t => {
  const previousResizeObserver = globalThis.ResizeObserver;
  const previousRaf = globalThis.requestAnimationFrame;
  const previousCancelRaf = globalThis.cancelAnimationFrame;
  let nextRafId = 1;
  const queuedRaf = new Map();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.requestAnimationFrame = cb => {
    const id = nextRafId++;
    queuedRaf.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = id => { queuedRaf.delete(id); };
  t.after(() => {
    globalThis.ResizeObserver = previousResizeObserver;
    globalThis.requestAnimationFrame = previousRaf;
    globalThis.cancelAnimationFrame = previousCancelRaf;
  });

  const flushFrame = () => {
    const callbacks = [...queuedRaf.entries()];
    queuedRaf.clear();
    for (const [, cb] of callbacks) cb();
  };

  let clock = 1000;
  let width = 120;
  let height = 40;
  const { doc, host } = createDomStub();
  const win = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      scrollPaddingTop: '8px',
      scrollPaddingRight: '8px',
      scrollPaddingBottom: '8px',
      scrollPaddingLeft: '8px',
      getPropertyValue: () => '8px',
    }),
  };
  doc.defaultView = win;
  doc.body = doc.createElement('body');
  doc.documentElement = doc.createElement('html');
  host.hidden = true;

  const el = doc.createElement('div');
  el.setAttribute = (k, v) => el.attributes.set(k, String(v));
  el.getAttribute = k => el.attributes.get(k) ?? null;
  el.removeAttribute = k => el.attributes.delete(k);
  el.style.getPropertyValue = k => el.style.values.get(k) ?? '';
  el.getBoundingClientRect = () => ({ left: 0, top: 0, right: width, bottom: height, width, height });
  el.getClientRects = () => [{ width, height }];
  doc.documentElement.setAttribute = () => {};
  doc.body.nodeType = 1;

  const planner = new FlightUiPlanner(host, { now: () => clock });
  planner.setElements('widget', [{
    id: 'box',
    element: el,
    priority: 100,
    preferredPosition: 'top-right',
    minWidth: 80,
    minHeight: 32,
    spill: 'never',
  }]);
  flushFrame(); // Initial layout commits and schedules quiet-frame reset.
  flushFrame(); // Quiet frame clears _awaitingRoEcho & _roStreak.
  assert.equal(planner._roStreak, 0);

  // Even only 16ms apart (< 120ms), 6 independent content resizes separated by one quiet frame all commit,
  // and multiple coalesced RO callbacks before the frame runs do not inflate _roStreak.
  for (let i = 1; i <= 6; i += 1) {
    clock += 16;
    width = 140 + i * 10;
    planner.requestLayout({ fromResizeObserver: true });
    planner.requestLayout({ fromResizeObserver: true });
    planner.requestLayout({ fromResizeObserver: true });
    assert.equal(planner._roStreak, 1);
    flushFrame(); // Commits new width.
    flushFrame(); // Quiet frame resets _roStreak -> 0.
    assert.equal(planner._roStreak, 0);
    assert.equal(el.style.values.get('--planner-left'), `${1192 - width}px`);
  }

  // Rapid consecutive monotonic frame-to-frame RO resizes without quiet frames all reconcile without stalling.
  width = 300;
  planner.requestLayout();
  flushFrame(); // Commits 300, queues quiet reset + arms _awaitingRoEcho.
  for (let i = 1; i <= 6; i += 1) {
    clock += 16;
    width = 300 + i * 10;
    planner.requestLayout({ fromResizeObserver: true });
    assert.equal(planner._roStreak, i);
    flushFrame();
    assert.equal(el.style.values.get('--planner-left'), `${1192 - width}px`);
  }

  // A single transient blip (360 -> 280 -> 360) reconciles cleanly, while a repeating
  // oscillation (360 -> 280 -> 360 -> 280 -> 360) halts on the 3rd visit until a quiet frame.
  clock += 16;
  width = 280;
  planner.requestLayout({ fromResizeObserver: true });
  flushFrame();
  assert.equal(el.style.values.get('--planner-left'), `${1192 - 280}px`);

  clock += 16;
  width = 360;
  planner.requestLayout({ fromResizeObserver: true });
  flushFrame();
  assert.equal(el.style.values.get('--planner-left'), `${1192 - 360}px`);

  clock += 16;
  width = 280;
  planner.requestLayout({ fromResizeObserver: true });
  flushFrame();
  assert.equal(el.style.values.get('--planner-left'), `${1192 - 280}px`);

  clock += 16;
  width = 360;
  planner.requestLayout({ fromResizeObserver: true });
  flushFrame();
  assert.equal(el.style.values.get('--planner-left'), `${1192 - 280}px`);

  // After one quiet frame without further echoes, tracking resets and accepts the next resize.
  flushFrame();
  assert.equal(planner._roStreak, 0);
  assert.equal(planner._roSeenStates.size, 0);
  width = 360;
  planner.requestLayout({ fromResizeObserver: true });
  flushFrame();
  assert.equal(el.style.values.get('--planner-left'), `${1192 - 360}px`);

  // Clipped width wrapping oscillation (40px <-> 60px under --planner-max-width) with a stacked sibling
  // halts the repeating loop and restores pre-measure --planner-max-width cleanly.
  const el2 = doc.createElement('div');
  el2.setAttribute = (k, v) => el2.attributes.set(k, String(v));
  el2.getAttribute = k => el2.attributes.get(k) ?? null;
  el2.removeAttribute = k => el2.attributes.delete(k);
  el2.style.getPropertyValue = k => el2.style.values.get(k) ?? '';
  el2.getBoundingClientRect = () => ({ left: 0, top: 0, right: 120, bottom: 32, width: 120, height: 32 });
  el2.getClientRects = () => [{ width: 120, height: 32 }];
  win.innerWidth = 320;
  width = 400;
  height = 40;
  planner.setElements('widget', [
    {
      id: 'box',
      element: el,
      priority: 100,
      preferredPosition: 'top-right',
      minWidth: 80,
      minHeight: 32,
      spill: 'never',
    },
    {
      id: 'below',
      element: el2,
      priority: 50,
      preferredPosition: 'top-right',
      minWidth: 80,
      minHeight: 32,
      spill: 'never',
    },
  ]);
  flushFrame();
  assert.equal(el.style.values.get('--planner-max-width'), '304px');
  assert.equal(el2.style.values.get('--planner-top'), '54px');

  clock += 16;
  height = 60;
  planner.requestLayout({ fromResizeObserver: true });
  flushFrame();
  assert.equal(el2.style.values.get('--planner-top'), '74px');

  clock += 16;
  height = 40;
  planner.requestLayout({ fromResizeObserver: true });
  flushFrame();
  assert.equal(el2.style.values.get('--planner-top'), '54px');

  clock += 16;
  height = 60;
  planner.requestLayout({ fromResizeObserver: true });
  flushFrame();
  assert.equal(el2.style.values.get('--planner-top'), '74px');

  clock += 16;
  height = 40;
  planner.requestLayout({ fromResizeObserver: true });
  flushFrame();
  assert.equal(el.style.values.get('--planner-max-width'), '304px');
  assert.equal(el2.style.values.get('--planner-top'), '74px');
  assert.equal(planner._roSeenStates.size, 2);
  flushFrame();
  assert.equal(planner._roSeenStates.size, 0);
  planner.dispose();
});


test('FlightUiPlanner observes generated panel cards, re-layouts on card size changes, and unobserves disposed cards', t => {
  const previousResizeObserver = globalThis.ResizeObserver;
  const previousRaf = globalThis.requestAnimationFrame;
  const previousCancelRaf = globalThis.cancelAnimationFrame;
  const observed = new Set();
  const unobserved = [];
  let disconnected = false;
  let roCallback = null;
  globalThis.ResizeObserver = class {
    constructor(cb) { roCallback = cb; }
    observe(target) { observed.add(target); }
    unobserve(target) { observed.delete(target); unobserved.push(target); }
    disconnect() { disconnected = true; }
  };
  globalThis.requestAnimationFrame = cb => { cb(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    globalThis.ResizeObserver = previousResizeObserver;
    globalThis.requestAnimationFrame = previousRaf;
    globalThis.cancelAnimationFrame = previousCancelRaf;
  });

  const { doc, host } = createDomStub();
  const win = {
    innerWidth: 420,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      scrollPaddingTop: '8px',
      scrollPaddingRight: '8px',
      scrollPaddingBottom: '8px',
      scrollPaddingLeft: '8px',
      getPropertyValue: () => '8px',
    }),
  };
  doc.defaultView = win;
  doc.body = doc.createElement('body');
  doc.documentElement = doc.createElement('html');
  doc.documentElement.setAttribute = () => {};
  doc.body.nodeType = 1;

  const origCreateElement = doc.createElement.bind(doc);
  doc.createElement = tagName => {
    const el = origCreateElement(tagName);
    el.setAttribute = (k, v) => el.attributes.set(k, String(v));
    el.getAttribute = k => el.attributes.get(k) ?? null;
    el.removeAttribute = k => el.attributes.delete(k);
    el.style.getPropertyValue = k => el.style.values.get(k) ?? '';
    el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 140, bottom: 32, width: 140, height: 32 });
    el.getClientRects = () => [{ width: 140, height: 32 }];
    return el;
  };

  let card1Height = 104;
  let card1 = null;
  let card2 = null;
  const elBelow = doc.createElement('div');
  elBelow.getBoundingClientRect = () => ({ left: 0, top: 0, right: 240, bottom: 32, width: 240, height: 32 });
  elBelow.getClientRects = () => [{ width: 240, height: 32 }];
  const planner = new FlightUiPlanner(host, { now: () => 1000 });

  // Thrown render() rolls back before observing any cards.
  assert.throws(() => {
    planner.setPanels('broken', [
      { id: 'first', priority: 10, minWidth: 200, render: () => {} },
      { id: 'second', priority: 5, minWidth: 200, render: () => { throw new Error('boom'); } },
    ]);
  }, /boom/);
  assert.equal(observed.size, 2); // host + disclosure summary
  assert.equal(planner._observedElements.size, 2);

  planner.setElements('widgetBelow', [{
    id: 'below',
    element: elBelow,
    priority: 50,
    preferredPosition: 'top-right',
    fallbackPositions: [],
    minWidth: 240,
    minHeight: 32,
    spill: 'never',
  }]);
  planner.setPanels('ownerA', [
    {
      id: 'topCard',
      priority: 100,
      preferredPosition: 'top-right',
      minWidth: 240,
      render: () => {},
      onCard: el => {
        card1 = el;
        el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 240, bottom: card1Height, width: 240, height: card1Height });
        el.getClientRects = () => [{ width: 240, height: card1Height }];
      },
    },
    {
      id: 'leftCard',
      priority: 80,
      preferredPosition: 'bottom-left',
      minWidth: 140,
      render: () => {},
      onCard: el => {
        card2 = el;
      },
    },
  ]);

  assert.equal(observed.has(card1), true);
  assert.equal(observed.has(card2), true);
  assert.equal(elBelow.style.values.get('--planner-top'), '118px');

  // Growing card1 height triggers ResizeObserver and shifts elBelow down cleanly without overlap.
  card1Height = 160;
  roCallback();
  assert.equal(elBelow.style.values.get('--planner-top'), '174px');

  // Replacing or clearing panels unobserves disposed cards while leaving remaining owners observed.
  const previousCard1 = card1;
  planner.setPanels('ownerA', [
    {
      id: 'replacement',
      priority: 100,
      preferredPosition: 'top-right',
      minWidth: 240,
      render: () => {},
    },
  ]);
  assert.equal(observed.has(previousCard1), false);
  assert.equal(observed.has(card2), false);
  assert.equal(unobserved.includes(previousCard1), true);
  assert.equal(unobserved.includes(card2), true);

  planner.setPanels('ownerA', []);
  assert.equal(observed.size, 3); // host + disclosure summary + elBelow
  planner.setElements('widgetBelow', []);
  assert.equal(observed.size, 2); // host + disclosure summary
  assert.equal(planner._observedElements.size, 2);

  // When disclosure summary has rendered dimensions, planner places it using its measured width.
  planner.summary.getBoundingClientRect = () => ({ left: 0, top: 0, right: 188, bottom: 44, width: 188, height: 44 });
  const setTallRect = el => {
    el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 280, bottom: 104, width: 280, height: 104 });
    el.getClientRects = () => [{ width: 280, height: 104 }];
  };
  planner.setPanels('overflowOwner', [
    { id: 'bigA', priority: 100, preferredPosition: 'top-right', minWidth: 280, render: () => {}, onCard: setTallRect },
    { id: 'bigB', priority: 50, preferredPosition: 'top-right', minWidth: 280, render: () => {}, onCard: setTallRect },
    { id: 'bigC', priority: 10, preferredPosition: 'top-right', minWidth: 280, render: () => {}, onCard: setTallRect },
  ]);
  roCallback();
  assert.equal(planner.disclosure.hidden, false);
  assert.equal(planner.disclosure.getAttribute('data-planner-disclosure'), 'true');
  assert.equal(planner.disclosure.style.values.get('--planner-left'), `${412 - 188}px`);

  planner.dispose();
  assert.equal(disconnected, true);
  assert.equal(planner._observedElements.size, 0);
});


test('FlightUiPlanner dispose unmounts cards, runs panel cleanups, unbinds localization, and resets safe playfield', ctx => {
  const previousResizeObserver = globalThis.ResizeObserver;
  const previousRaf = globalThis.requestAnimationFrame;
  const previousCancelRaf = globalThis.cancelAnimationFrame;
  const previousLanguage = getLanguage();
  const storage = { setItem() {} };
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.requestAnimationFrame = cb => { cb(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  ctx.after(() => {
    setLanguage(previousLanguage, storage);
    globalThis.ResizeObserver = previousResizeObserver;
    globalThis.requestAnimationFrame = previousRaf;
    globalThis.cancelAnimationFrame = previousCancelRaf;
  });

  setLanguage('ko', storage);
  const { doc, host } = createDomStub();
  host.removeEventListener = (type, listener) => {
    const list = host.listeners.get(type);
    if (list) host.listeners.set(type, list.filter(fn => fn !== listener));
  };
  const win = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      scrollPaddingTop: '8px',
      scrollPaddingRight: '8px',
      scrollPaddingBottom: '8px',
      scrollPaddingLeft: '8px',
      getPropertyValue: () => '8px',
    }),
  };
  doc.defaultView = win;
  doc.body = doc.createElement('body');
  doc.documentElement = doc.createElement('html');
  doc.documentElement.setAttribute = () => {};
  doc.body.nodeType = 1;

  const origCreateElement = doc.createElement.bind(doc);
  doc.createElement = tagName => {
    const el = origCreateElement(tagName);
    el.setAttribute = (k, v) => el.attributes.set(k, String(v));
    el.getAttribute = k => el.attributes.get(k) ?? null;
    el.removeAttribute = k => el.attributes.delete(k);
    el.style.getPropertyValue = k => el.style.values.get(k) ?? '';
    el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 240, bottom: 104, width: 240, height: 104 });
    el.getClientRects = () => [{ width: 240, height: 104 }];
    return el;
  };

  let titleCalls = 0;
  let cleanupCalls = 0;
  let cardEl = null;
  const planner = new FlightUiPlanner(host, { now: () => 1000 });
  planner.setPanels('owner', [{
    id: 'active-panel',
    priority: 100,
    preferredPosition: 'top-right',
    minWidth: 240,
    reservePlayfield: true,
    title: () => {
      titleCalls += 1;
      return t('flight.ui.more');
    },
    render: () => () => { cleanupCalls += 1; },
    onCard: el => { cardEl = el; },
  }]);

  assert.equal(titleCalls, 1);
  assert.equal(planner.row.children.length, 1);
  assert.equal(doc.documentElement.style.values.get('--flight-safe-top'), '118px');
  assert.equal(doc.documentElement.style.values.get('--flight-panels-top'), '118px');
  assert.equal(planner.getSafePlayfield().top, 118);

  planner.dispose();

  assert.equal(cleanupCalls, 1);
  assert.equal(cardEl.parentNode, null);
  assert.equal(planner.row.children.length, 0);
  assert.equal(planner.owners.size, 0);
  assert.equal(planner.elementOwners.size, 0);
  assert.equal(planner.host.hidden, true);
  assert.equal(planner.disclosure.hidden, true);
  assert.deepEqual(planner.getSafePlayfield(), { top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 });
  assert.equal(doc.documentElement.style.values.get('--flight-safe-top'), undefined);
  assert.equal(doc.documentElement.style.values.get('--flight-panels-top'), undefined);
  assert.equal(host.listeners.get('keydown')?.length ?? 0, 0);

  setLanguage('en', storage);
  assert.equal(titleCalls, 1);
});
