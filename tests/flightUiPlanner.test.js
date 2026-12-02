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
  const rightPanel = { id: 'right-panel', preferredPosition: 'top-right', minWidth: 300 };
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
