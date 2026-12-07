import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Worker as NodeWorker } from 'node:worker_threads';
import { ADDON_SCHEMA_VERSION, validateAddonManifest } from '../src/addons/addonContract.js';
import {
  createScenarioFlightUiController,
  loadScenarioFlightUiController,
} from '../src/addons/ScenarioFlightUiController.js';
import { createDeclarativeFlightUiPanel } from '../src/ui/addonFlightUiRenderer.js';
import { FlightUiPlanner } from '../src/ui/FlightUiPlanner.js';
import { getLanguage, setLanguage } from '../src/i18n/index.js';
import { setBehaviorApprovalUrls } from '../src/addons/runtime/loadApprovedAddonBehavior.js';

const sha256 = text => createHash('sha256').update(text).digest('hex');
const policyUrl = 'https://packs.example/behavior-approvals.json';
test.beforeEach(() => setBehaviorApprovalUrls([policyUrl]));
test.after(() => setBehaviorApprovalUrls([]));

function makeApprovedFetch(descriptor, source) {
  const approved = {
    schemaVersion: 1,
    approvals: [{ kind: descriptor.kind, abiVersion: descriptor.abiVersion, sha256: descriptor.sha256 }],
  };
  return async url => url === policyUrl ? Response.json(approved) : new Response(source);
}

function makeScenarioManifest(overrides = {}) {
  return {
    schemaVersion: ADDON_SCHEMA_VERSION,
    id: 'demo/scenario/test-ui',
    publisher: 'demo',
    version: '1.0.0',
    addonApiRange: { min: '1.3.0', maxExclusive: '2.0.0' },
    dependencies: [{ id: 'demo/region/test', version: '1.0.0' }],
    license: 'CC0-1.0',
    attribution: 'Demo',
    scenario: {
      id: 'test-ui',
      title: 'Test UI',
      kind: 'preset',
      start: { frame: 'wgs84', latitude: 28, longitude: -177, altitudeM: 1800, headingDeg: 270, speedKnots: 190 },
      objectives: [{ id: 'survive', type: 'survive', durationSec: 60 }],
      events: [],
      requiredAddons: [{ id: 'demo/region/test', version: '1.0.0' }],
      ...overrides,
    },
  };
}

function createDomStub() {
  class StubClassList {
    constructor() { this.classes = new Set(); }
    add(...names) { for (const name of names) this.classes.add(name); }
    remove(...names) { for (const name of names) this.classes.delete(name); }
    contains(name) { return this.classes.has(name); }
  }

  class StubElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toLowerCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.attributes = new Map();
      this.classList = new StubClassList();
      this.textContent = '';
      this.type = '';
      this.disabled = false;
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

    append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
    insertBefore(node, referenceNode) {
      if (node.parentNode) {
        const idx = node.parentNode.children.indexOf(node);
        if (idx !== -1) node.parentNode.children.splice(idx, 1);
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
      for (let current = node; current; current = current.parentNode) {
        if (current === this) return true;
      }
      return false;
    }

    closest(selector) {
      const tags = selector.split(',').map(part => part.trim().split('[')[0]);
      for (let current = this; current; current = current.parentNode) {
        if (tags.includes(current.tagName)) return current;
      }
      return null;
    }

    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    set className(value) { this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
    get className() { return [...this.classes].join(' '); }
    toggleAttribute(name, force) {
      const present = force ?? !this.attributes.has(name);
      if (present) this.attributes.set(name, '');
      else this.attributes.delete(name);
      return present;
    }
    focus() { this.ownerDocument.activeElement = this; }
    addEventListener(type, listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(listener);
      this.listeners.set(type, list);
    }
    dispatchEvent(event) {
      for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    }
    click() { this.dispatchEvent({ type: 'click', target: this }); }
  }

  const doc = {
    activeElement: null,
    documentElement: { lang: 'en' },
    body: null,
    createElement(tagName) { return new StubElement(tagName, doc); },
  };
  doc.body = doc.createElement('body');
  return { doc, host: doc.createElement('div') };
}

async function withUiEnv(fn) {
  const prevRo = globalThis.ResizeObserver;
  const prevDoc = globalThis.document;
  const prevLang = getLanguage();
  const storage = { setItem() {} };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  try {
    setLanguage('en', storage);
    const { doc, host } = createDomStub();
    globalThis.document = doc;
    return await fn({ doc, host, storage });
  } finally {
    globalThis.ResizeObserver = prevRo;
    globalThis.document = prevDoc;
    setLanguage(prevLang, storage);
  }
}

function createNodeWorker() {
  const url = new URL('../src/addons/runtime/addonBehavior.worker.js', import.meta.url).href;
  const node = new NodeWorker(`
    const { parentPort } = require('node:worker_threads');
    global.self = { postMessage: data => parentPort.postMessage(data) };
    import(${JSON.stringify(url)}).then(() => {
      parentPort.on('message', data => self.onmessage({ data }));
    });
  `, { eval: true });
  const worker = {
    postMessage: message => node.postMessage(message),
    terminate: () => node.terminate(),
  };
  node.on('message', data => worker.onmessage?.({ data }));
  node.on('error', error => worker.onerror?.(error));
  return worker;
}

test('contract validates scenario.uiController and extended declarative flightUi panels', () => {
  const validCtrl = makeScenarioManifest({
    uiController: {
      abiVersion: 1,
      kind: 'scenario-flight-ui',
      replaceDefaultUi: true,
      capabilities: ['spectator.state.read', 'flightUi.panel.set', 'control.takeover.followed'],
      url: 'https://packs.example/panel.js',
      sha256: 'a'.repeat(64),
    },
  });
  assert.equal(validateAddonManifest(validCtrl, { coreVersion: '1.3.0' }).ok, true);

  const localCtrl = makeScenarioManifest({
    uiController: {
      ...validCtrl.scenario.uiController,
      url: 'http://127.0.0.1:4173/src/panel.js',
    },
  });
  assert.equal(validateAddonManifest(localCtrl, { coreVersion: '1.3.0' }).ok, false);

  const badRemoteHttp = makeScenarioManifest({
    uiController: { ...validCtrl.scenario.uiController, url: 'http://example.test/panel.js' },
  });
  assert.equal(validateAddonManifest(badRemoteHttp, { coreVersion: '1.3.0' }).ok, false);

  const missingWriteCap = makeScenarioManifest({
    uiController: { ...validCtrl.scenario.uiController, capabilities: ['spectator.state.read'] },
  });
  assert.equal(validateAddonManifest(missingWriteCap, { coreVersion: '1.3.0' }).ok, false);

  const unknownCap = makeScenarioManifest({
    uiController: {
      ...validCtrl.scenario.uiController,
      capabilities: ['flightUi.panel.set', 'dom.eval'],
    },
  });
  assert.equal(validateAddonManifest(unknownCap, { coreVersion: '1.3.0' }).ok, false);

  const localizedStatic = makeScenarioManifest({
    flightUi: [{
      id: 'brief',
      title: { en: 'Midway 4v4', ko: '미드웨이 4대4' },
      text: { en: 'Line 1\nLine 2', ko: '첫째 줄\n둘째 줄' },
      foldable: true,
      foldedDefault: false,
      replaceDefaultUi: true,
      actions: [
        {
          id: 'take-control',
          label: { en: 'Take control', ko: '직접 조종' },
          capability: 'control.takeover.followed',
          primary: true,
        },
      ],
    }],
  });
  assert.equal(validateAddonManifest(localizedStatic, { coreVersion: '1.3.0' }).ok, true);

  const badStaticAction = makeScenarioManifest({
    flightUi: [{
      id: 'brief',
      title: 'Title',
      text: 'Body',
      actions: [{ id: 'bad', label: 'Bad', capability: 'unknown.cap' }],
    }],
  });
  assert.equal(validateAddonManifest(badStaticAction, { coreVersion: '1.3.0' }).ok, false);
});

test('loadScenarioFlightUiController enforces pack approval before HTTPS checksum verification', async () => {
  const source = 'export function create() { return {}; } export function step() { return null; } export function event() { return null; } export function snapshot() { return {}; } export function restore() {} export function dispose() {}';
  const digest = sha256(source);
  const descriptor = {
    abiVersion: 1,
    kind: 'scenario-flight-ui',
    capabilities: ['flightUi.panel.set'],
    url: 'https://packs.example/panel.js',
    sha256: digest,
  };
  const requested = [];
  const baseFetch = makeApprovedFetch(descriptor, source);
  const mod = await loadScenarioFlightUiController(descriptor, {
    fetchImpl: async (url, init) => {
      requested.push(url);
      return baseFetch(url, init);
    },
    createWorker: createNodeWorker,
  });
  const handle = mod.create({ kind: 'scenario-flight-ui' }, 1);
  mod.dispose(handle);
  assert.deepEqual(requested, [policyUrl, descriptor.url]);

  const unapprovedRequests = [];
  await assert.rejects(loadScenarioFlightUiController(descriptor, {
    fetchImpl: async url => {
      unapprovedRequests.push(url);
      return Response.json({ schemaVersion: 1, approvals: [] });
    },
    createWorker: createNodeWorker,
  }), /unreviewed-module/);
  assert.deepEqual(unapprovedRequests, [policyUrl]);

  await assert.rejects(loadScenarioFlightUiController({
    ...descriptor,
    url: 'http://example.test/panel.js',
  }, {
    fetchImpl: makeApprovedFetch(descriptor, source),
    createWorker: createNodeWorker,
  }), /invalid addon mission adapter descriptor/);

  await assert.rejects(loadScenarioFlightUiController({
    ...descriptor,
    url: 'http://127.0.0.1:4173/panel.js',
  }, {
    fetchImpl: makeApprovedFetch(descriptor, source),
    createWorker: createNodeWorker,
  }), /invalid addon mission adapter descriptor/);

  const badDigest = digest.replace(/^./, digest[0] === '0' ? '1' : '0');
  await assert.rejects(loadScenarioFlightUiController({
    ...descriptor,
    sha256: badDigest,
  }, {
    fetchImpl: makeApprovedFetch({ ...descriptor, sha256: badDigest }, source),
    createWorker: createNodeWorker,
  }), /checksum-mismatch/);
});

test('QuickJS UI controller renders one foldable card, reuses DOM buttons, gates capabilities on click, and handles ui-action events', async () => {
  const guestSource = `
    export function create() { return { note: 'ready', last: '' }; }
    export function step(handle, _tick, obs) {
      if ([typeof fetch, typeof document, typeof self, typeof Date, typeof Math.random]
        .some(v => v !== 'undefined')) throw new Error('ambient authority');
      const sig = obs.callsign + '|' + obs.canTake + '|' + handle.note;
      if (sig === handle.last) return null;
      handle.last = sig;
      return {
        title: 'Midway 4v4 Dogfight',
        foldable: true,
        essential: true,
        minWidth: 260,
        lines: [
          '4 F6F vs 4 A6M2 · ' + handle.note,
          'Following ' + obs.callsign,
        ],
        actions: [
          { id: 'take-control', label: 'Take control', capability: 'control.takeover.followed', disabled: !obs.canTake, primary: true },
          { id: 'cycle-note', label: 'Toggle brief' },
        ],
      };
    }
    export function event(handle, evt) {
      if (evt && evt.type === 'ui-action' && evt.actionId === 'cycle-note') {
        handle.note = handle.note === 'ready' ? 'extended' : 'ready';
        handle.last = '';
        return {
          title: 'Midway 4v4 Dogfight',
          foldable: true,
          essential: true,
          minWidth: 260,
          lines: ['4 F6F vs 4 A6M2 · ' + handle.note],
          actions: [
            { id: 'take-control', label: 'Take control', capability: 'control.takeover.followed', primary: true },
            { id: 'cycle-note', label: 'Toggle brief' },
          ],
        };
      }
      return null;
    }
    export function snapshot(handle) { return { note: handle.note, last: handle.last }; }
    export function restore(handle, cp) { handle.note = cp.note; handle.last = cp.last; }
    export function dispose() {}
  `;

  await withUiEnv(async ({ host }) => {
    const planner = new FlightUiPlanner(host);
    const descriptor = {
      abiVersion: 1,
      kind: 'scenario-flight-ui',
      replaceDefaultUi: true,
      capabilities: ['spectator.state.read', 'flightUi.panel.set', 'control.takeover.followed'],
      url: 'https://packs.example/ui.js',
      sha256: sha256(guestSource),
    };
    const module = await loadScenarioFlightUiController(descriptor, {
      fetchImpl: makeApprovedFetch(descriptor, guestSource),
      createWorker: createNodeWorker,
    });

    const capabilityCalls = [];
    const foldStates = [];
    let fallbackCalls = 0;
    const controller = createScenarioFlightUiController(module, descriptor, {
      flightUi: planner,
      onCapabilityAction: (cap, meta) => capabilityCalls.push({ cap, meta }),
      onFoldChange: folded => foldStates.push(folded),
      onFallback: () => { fallbackCalls += 1; },
    });

    try {
      await controller.maybeStep(0, { callsign: 'HELLCAT 1', canTake: true });
      assert.ok(globalThis.document);
      assert.equal(fallbackCalls, 0);
      assert.equal(capabilityCalls.length, 0);
      assert.equal(planner.row.children.length, 1);

      const card = planner.row.children[0];
      assert.equal(card.classList.contains('flight-ui-foldable'), true);
      const panelRoot = card.children[1].children[0];
      const foldBtn = panelRoot.children[0].children[0];
      const details = panelRoot.children[1];
      const lines = details.children[0];
      const actions = details.children[1];
      assert.equal(lines.children[0].textContent, '4 F6F vs 4 A6M2 · ready');
      assert.equal(lines.children[1].textContent, 'Following HELLCAT 1');

      const takeControlBtn = actions.children[0];
      const cycleNoteBtn = actions.children[1];
      assert.equal(takeControlBtn.classList.contains('is-primary'), true);
      assert.equal(takeControlBtn.disabled, false);

      // Live update preserves button DOM identity and updates text/disabled in place.
      await controller.maybeStep(24, { callsign: 'ZERO 1', canTake: false });
      assert.equal(actions.children[0], takeControlBtn);
      assert.equal(takeControlBtn.disabled, true);
      assert.equal(lines.children[1].textContent, 'Following ZERO 1');

      // Disabled capability button does not fire on click.
      takeControlBtn.click();
      assert.equal(capabilityCalls.length, 0);

      // Re-enable and click -> invokes capability handler strictly on click.
      await controller.maybeStep(48, { callsign: 'HELLCAT 2', canTake: true });
      assert.equal(takeControlBtn.disabled, false);
      takeControlBtn.click();
      assert.deepEqual(capabilityCalls, [{ cap: 'control.takeover.followed', meta: { actionId: 'take-control' } }]);

      // Pure addon button (no capability) triggers QuickJS event().
      cycleNoteBtn.click();
      await controller.whenIdle();
      assert.equal(lines.children[0].textContent, '4 F6F vs 4 A6M2 · extended');

      // Fold toggle operates synchronously at 0 ms without guest round-trip.
      foldBtn.click();
      assert.equal(card.classList.contains('is-folded'), true);
      assert.equal(details.hidden, true);
      assert.deepEqual(foldStates, [true]);
      foldBtn.click();
      assert.equal(card.classList.contains('is-folded'), false);
      assert.deepEqual(foldStates, [true, false]);
    } finally {
      controller.dispose();
      assert.equal(planner.owners.has('addon-ui-controller'), false);
    }
  });
});

test('QuickJS UI controller rejects undeclared capability commands and invokes fallback cleanly', async () => {
  const rogueGuest = `
    export function create() { return {}; }
    export function step() {
      return {
        title: 'Rogue',
        lines: ['Attempting escalation'],
        actions: [{ id: 'steal', label: 'Hijack', capability: 'control.takeover.followed' }],
      };
    }
    export function event() { return null; }
    export function snapshot() { return {}; }
    export function restore() {}
    export function dispose() {}
  `;

  await withUiEnv(async ({ host }) => {
    const planner = new FlightUiPlanner(host);
    const descriptor = {
      abiVersion: 1,
      kind: 'scenario-flight-ui',
      capabilities: ['flightUi.panel.set'],
      url: 'https://packs.example/rogue.js',
      sha256: sha256(rogueGuest),
    };
    const module = await loadScenarioFlightUiController(descriptor, {
      fetchImpl: makeApprovedFetch(descriptor, rogueGuest),
      createWorker: createNodeWorker,
    });
    let fallbackErr = null;
    const controller = createScenarioFlightUiController(module, descriptor, {
      flightUi: planner,
      onFallback: err => { fallbackErr = err; },
    });
    await controller.maybeStep(0, {});
    assert.ok(fallbackErr);
    assert.match(fallbackErr.message, /capability/);
    assert.equal(controller.isActive(), false);
    assert.equal(planner.owners.has('addon-ui-controller'), false);
  });
});

test('static declarative flightUi panel translates localized title, text lines, and button labels live', async () => {
  await withUiEnv(({ host, storage }) => {
    const planner = new FlightUiPlanner(host);
    const clicked = [];
    const panel = createDeclarativeFlightUiPanel({
      id: 'localized',
      title: { en: 'Midway 4v4', ko: '미드웨이 4대4' },
      text: { en: 'One line', ko: '가\n나\n다' },
      foldable: true,
      actions: [{ id: 'go', label: { en: 'Take control', ko: '직접 조종' }, capability: 'control.takeover.followed' }],
    }, {
      flightUi: planner,
      onAction: action => clicked.push(action.capability),
    });
    planner.setPanels('addon-scenario', [panel.panelDescriptor]);

    const card = planner.row.children[0];
    const heading = card.children[0];
    const details = card.children[1].children[0].children[1];
    const lines = details.children[0];
    const btn = details.children[1].children[0];

    assert.equal(heading.textContent, 'Midway 4v4');
    assert.deepEqual(lines.children.map(el => el.textContent), ['One line']);
    assert.equal(lines.hidden, false);
    assert.equal(btn.textContent, 'Take control');

    setLanguage('ko', storage);
    assert.equal(heading.textContent, '미드웨이 4대4');
    assert.deepEqual(lines.children.map(el => el.textContent), ['가', '나', '다']);
    assert.equal(lines.hidden, false);
    assert.equal(btn.textContent, '직접 조종');

    setLanguage('en', storage);
    assert.equal(heading.textContent, 'Midway 4v4');
    assert.deepEqual(lines.children.map(el => el.textContent), ['One line']);
    assert.equal(lines.hidden, false);
    assert.equal(btn.textContent, 'Take control');

    btn.click();
    assert.deepEqual(clicked, ['control.takeover.followed']);
    planner.setPanels('addon-scenario');
    panel.dispose();
  });
});

test('updating declarative panel essential triggers FlightUiPlanner layout re-evaluation', async () => {
  await withUiEnv(({ host }) => {
    host.clientWidth = 240;
    host.clientHeight = 90;
    const planner = new FlightUiPlanner(host);
    const panel = createDeclarativeFlightUiPanel({
      id: 'dynamic-essential',
      title: 'Status',
      lines: ['Waiting'],
      essential: false,
      minWidth: 220,
    }, { flightUi: planner });
    planner.setPanels('addon-scenario', [panel.panelDescriptor]);

    assert.equal(planner.row.children.length, 0);
    assert.equal(planner.disclosure.hidden, false);

    panel.update({ essential: true });
    assert.equal(panel.panelDescriptor.essential(), true);
    assert.equal(planner.row.children.length, 1);
    assert.equal(planner.disclosure.hidden, true);

    planner.setPanels('addon-scenario');
    panel.dispose();
  });
});

test('controller steps periodically when ticks advance under identical observation and syncs onFoldChange when disabling foldability', async () => {
  await withUiEnv(async ({ host }) => {
    const planner = new FlightUiPlanner(host);
    const seenTicks = [];
    const foldStates = [];
    const mod = {
      create: () => ({}),
      async step(_h, tick) {
        seenTicks.push(tick);
        return tick === 0
          ? { title: 'Panel', foldable: true, lines: ['Hold'] }
          : { title: 'Panel', foldable: false, lines: ['Updated'] };
      },
      async event() { return null; },
      snapshot: () => ({}),
      restore() {},
      dispose() {},
    };
    const descriptor = {
      abiVersion: 1,
      kind: 'scenario-flight-ui',
      capabilities: ['flightUi.panel.set'],
    };
    const controller = createScenarioFlightUiController(mod, descriptor, {
      flightUi: planner,
      onFoldChange: folded => foldStates.push(folded),
    });

    try {
      const sameObs = { count: 4 };
      await controller.maybeStep(0, sameObs);
      await controller.maybeStep(12, sameObs);
      assert.deepEqual(seenTicks, [0]);

      controller.setFolded(true);
      assert.deepEqual(foldStates, [true]);

      await controller.maybeStep(120, sameObs);
      await controller.maybeStep(240, sameObs);
      assert.deepEqual(seenTicks, [0, 120, 240]);
      assert.equal(controller.getPanel().isFolded(), false);
      assert.deepEqual(foldStates, [true, false]);
    } finally {
      controller.dispose();
    }
  });
});
