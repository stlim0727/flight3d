import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { FlightUiPlanner } from '../src/ui/FlightUiPlanner.js';
import { SquadronSpectator } from '../src/ui/SquadronSpectator.js';
import { getLanguage, setLanguage } from '../src/i18n/index.js';

function createDomStub() {
  class StubClassList {
    constructor() {
      this.classes = new Set();
    }

    add(...names) {
      for (const name of names) this.classes.add(name);
    }

    remove(...names) {
      for (const name of names) this.classes.delete(name);
    }

    contains(name) {
      return this.classes.has(name);
    }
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
      this.className = '';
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
        if (tags.includes(current.tagName)) return current;
        current = current.parentNode;
      }
      return null;
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }

    set className(value) {
      this.classes = new Set(String(value).split(/\s+/).filter(Boolean));
    }

    get className() {
      return [...this.classes].join(' ');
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

    click() {
      this.dispatchEvent({ type: 'click', target: this });
    }
  }

  const doc = {
    activeElement: null,
    documentElement: { lang: 'en' },
    body: null,
    createElement(tagName) {
      return new StubElement(tagName, doc);
    },
  };
  doc.body = doc.createElement('body');
  const host = doc.createElement('div');
  return { doc, host };
}

function makeTarget(callsign, faction, x = 0, alive = true) {
  return {
    callsign,
    faction,
    alive,
    damage: 0,
    dogfightCannon: { rounds: 100, bullets: [] },
    position: new Vector3(x, 1850, 0),
    quaternion: new Quaternion(),
  };
}

function withSpectatorEnv(fn) {
  const PreviousResizeObserver = globalThis.ResizeObserver;
  const PreviousDocument = globalThis.document;
  const previousLanguage = getLanguage();
  const storage = { setItem() {} };
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };

  try {
    setLanguage('en', storage);
    const { doc, host } = createDomStub();
    globalThis.document = doc;
    return fn({ doc, host, storage });
  } finally {
    globalThis.ResizeObserver = PreviousResizeObserver;
    globalThis.document = PreviousDocument;
    setLanguage(previousLanguage, storage);
  }
}

test('SquadronSpectator coexists with addon scenario.flightUi in the shared dock across viewport sizes', () => {
  withSpectatorEnv(({ host }) => {
    const planner = new FlightUiPlanner(host);
    const scenarioPanel = {
      id: 'midway-4v4-brief',
      title: 'Midway 4v4',
      text: '4v4 encounter briefing.',
      essential: false,
      priority: 10,
      minWidth: 240,
    };
    const targets = [
      makeTarget('HELLCAT 1', 'friendly', 100),
      makeTarget('ZERO 1', 'hostile', -100),
    ];
    const sim = {
      flightUi: planner,
      missileCombat: { targets, elapsed: 0, dogfightSightings: new Set() },
      fly() {},
      gameFlow: { returnToLobby() {} },
    };
    const descriptor = {
      title: 'Midway 4v4 Dogfight',
      formations: [
        { id: 'hellcat', faction: 'friendly', aircraftId: 'f6f-hellcat' },
        { id: 'zero', faction: 'hostile', aircraftId: 'a6m2-zero' },
      ],
      objectives: [{ id: 'watch', type: 'survive', durationSec: 180 }],
    };

    planner.setPanels('addon-scenario', [scenarioPanel]);
    const spectator = new SquadronSpectator(sim, descriptor);

    assert.equal(host.hidden, false);
    assert.equal(planner.row.children.length, 2);
    assert.equal(planner.overflow.children.length, 0);
    assert.equal(planner.disclosure.hidden, true);
    assert.equal(planner.row.children[0].children[0].textContent, 'Midway 4v4 Dogfight');
    assert.equal(planner.row.children[1].children[0].textContent, 'Midway 4v4');

    // Portrait width (374 px): spectator stays visible, optional scenario panel collapses.
    host.clientWidth = 374;
    host.clientHeight = 180;
    planner.layout();
    assert.equal(planner.row.children.length, 1);
    assert.equal(planner.row.children[0].children[0].textContent, 'Midway 4v4 Dogfight');
    assert.equal(planner.overflow.children.length, 1);
    assert.equal(planner.overflow.children[0].children[0].textContent, 'Midway 4v4');
    assert.equal(planner.disclosure.hidden, false);
    assert.equal(host.attributes.has('data-disclosure-beside'), false);

    // Short landscape (560x90): spectator stays visible beside the disclosure.
    host.clientWidth = 560;
    host.clientHeight = 90;
    planner.layout();
    assert.equal(planner.row.children.length, 1);
    assert.equal(planner.overflow.children.length, 1);
    assert.equal(host.attributes.has('data-disclosure-beside'), true);

    spectator.dispose();
    planner.setPanels('addon-scenario');
    assert.equal(host.hidden, true);
  });
});

test('SquadronSpectator continues past the old time limit and ends when a side cannot fight', () => {
  withSpectatorEnv(({ host }) => {
    const planner = new FlightUiPlanner(host);
    const customTargets = [
      makeTarget('BLUE 1', 'friendly', 50),
      makeTarget('RED 1', 'hostile', -50),
    ];
    const combat = { targets: customTargets, elapsed: 0, dogfightSightings: new Set() };
    const sim = {
      flightUi: planner,
      missileCombat: combat,
      fly() {},
      gameFlow: { returnToLobby() {} },
    };

    const customSpectator = new SquadronSpectator(sim, {
      title: 'Custom Encounter',
      formations: [
        { id: 'blue-flight', faction: 'friendly', aircraftId: 'f16' },
        { id: 'red-flight', faction: 'hostile', aircraftId: 'f16' },
      ],
      objectives: [{ id: 'time-cap', type: 'survive', durationSec: 90 }],
    });
    customSpectator.refresh(combat);
    assert.equal(customSpectator.status.textContent, 'Blue Flight 1 · searching | Red Flight 1 · searching');
    assert.equal(customSpectator.finished, false);

    combat.elapsed = 240;
    customSpectator.refresh(combat);
    assert.equal(customSpectator.finished, false);

    customTargets[1].dogfightCannon.rounds = 0;
    customTargets[1].dogfightCannon.bullets = [{}];
    customSpectator.refresh(combat);
    assert.equal(customSpectator.finished, false);
    customTargets[1].dogfightCannon.bullets = [];
    customTargets[1].addonPilot = { error: null };
    customSpectator.refresh(combat);
    assert.equal(customSpectator.finished, false);
    customTargets[1].addonPilot.error = 'behavior-guest-error';
    customSpectator.refresh(combat);
    assert.equal(customSpectator.finished, true);
    assert.equal(customSpectator.status.textContent, 'Red Flight can no longer fight');

    customTargets[0].dogfightCannon.bullets = [{}];
    customSpectator.refresh(combat);
    assert.equal(customSpectator.finished, true);

    customTargets[0].dogfightCannon.bullets = [];
    customTargets[1].alive = false;
    combat.elapsed = 45;
    customSpectator.refresh(combat);
    assert.equal(customSpectator.finished, true);
    assert.equal(customSpectator.status.textContent, 'Blue Flight still airborne');
    customSpectator.dispose();

    const fallbackSpectator = new SquadronSpectator(sim, { title: 'Fallback' });
    fallbackSpectator.refresh({
      targets: [makeTarget('A', 'friendly', 0, false), makeTarget('B', 'hostile', 10, true)],
      elapsed: 10,
      dogfightSightings: new Set(),
    });
    assert.equal(fallbackSpectator.status.textContent, 'Hostile still airborne');
    fallbackSpectator.dispose();
  });
});

test('SquadronSpectator refresh cycles targets, auto-switches on loss, preserves DOM identity, and disables Next when <2 live', () => {
  withSpectatorEnv(({ host }) => {
    const planner = new FlightUiPlanner(host);
    const f1 = makeTarget('HELLCAT 1', 'friendly', 10);
    const f2 = makeTarget('HELLCAT 2', 'friendly', 20);
    const h1 = makeTarget('ZERO 1', 'hostile', 30);
    const combat = {
      targets: [f1, f2, h1],
      elapsed: 0,
      dogfightSightings: new Set(),
    };
    let flown = 0;
    let lobbyResumable = null;
    const sim = {
      flightUi: planner,
      missileCombat: combat,
      fly() { flown += 1; },
      gameFlow: { returnToLobby(resumable) { lobbyResumable = resumable; } },
    };

    const spectator = new SquadronSpectator(sim, {
      title: 'Midway 4v4 Dogfight',
      formations: [
        { id: 'hellcat', faction: 'friendly' },
        { id: 'zero', faction: 'hostile' },
      ],
    });

    const initialNextBtn = spectator.next;
    const initialCard = planner.row.children[0];
    const buttons = initialNextBtn.parentNode.children.filter(button => !button.hidden);
    assert.equal(buttons.length, 3);
    assert.equal(initialNextBtn.disabled, false);

    spectator.refresh(combat);
    assert.equal(spectator.followed, f1);
    assert.equal(spectator.followLabel.textContent, 'Following HELLCAT 1');
    assert.equal(spectator.anchor.position.x, 10);
    assert.equal(planner.row.children[0], initialCard);
    assert.equal(spectator.next, initialNextBtn);

    initialNextBtn.click();
    assert.equal(spectator.followed, f2);
    assert.equal(spectator.followLabel.textContent, 'Following HELLCAT 2');

    // Followed aircraft dies: refresh switches to first living target.
    f2.alive = false;
    combat.dogfightSightings.add('friendly');
    spectator.refresh(combat);
    assert.equal(spectator.followed, f1);
    assert.equal(spectator.anchor.position.x, 10);
    assert.equal(spectator.status.textContent, 'Hellcat 1 · spotted | Zero 1 · searching');
    assert.equal(spectator.next.disabled, false);

    // Only one aircraft left: Next button becomes disabled.
    h1.alive = false;
    spectator.refresh(combat);
    assert.equal(spectator.next.disabled, true);
    assert.equal(spectator.finished, true);
    assert.equal(spectator.status.textContent, 'Hellcat still airborne');

    buttons[1].click();
    buttons[2].click();
    assert.equal(flown, 1);
    assert.equal(lobbyResumable, false);

    spectator.dispose();
  });
});

test('SquadronSpectator updates localization live and unbinds all callbacks on dispose()', () => {
  withSpectatorEnv(({ doc, host, storage }) => {
    const planner = new FlightUiPlanner(host);
    const combat = {
      targets: [makeTarget('HELLCAT 1', 'friendly', 0), makeTarget('ZERO 1', 'hostile', 100)],
      elapsed: 12,
      dogfightSightings: new Set(['friendly']),
    };
    const sim = {
      flightUi: planner,
      missileCombat: combat,
      fly() {},
      gameFlow: { returnToLobby() {} },
    };

    const spectator = new SquadronSpectator(sim, {
      title: 'Midway 4v4 Dogfight',
      formations: [
        { id: 'hellcat', faction: 'friendly' },
        { id: 'zero', faction: 'hostile' },
      ],
    });
    assert.equal(doc.body.classList.contains('squadron-spectating'), true);

    spectator.refresh(combat);
    const statusEl = spectator.status;
    const followEl = spectator.followLabel;
    const buttons = spectator.next.parentNode.children.filter(button => !button.hidden);
    assert.deepEqual(buttons.map(btn => btn.textContent), ['Next aircraft', 'Restart', 'Lobby']);

    setLanguage('ko', storage);
    assert.equal(statusEl.textContent, 'Hellcat 1 · 포착 | Zero 1 · 탐색 중');
    assert.equal(followEl.textContent, '추적 중: HELLCAT 1');
    assert.deepEqual(buttons.map(btn => btn.textContent), ['다음 기체', '재시작', '로비']);

    spectator.dispose();
    assert.equal(doc.body.classList.contains('squadron-spectating'), false);
    assert.equal(planner.owners.has('spectator'), false);
    assert.equal(host.hidden, true);
    assert.equal(spectator.status, null);

    // Detached elements must not be touched by future language changes.
    setLanguage('en', storage);
    assert.equal(statusEl.textContent, 'Hellcat 1 · 포착 | Zero 1 · 탐색 중');
    assert.equal(followEl.textContent, '추적 중: HELLCAT 1');
    assert.deepEqual(buttons.map(btn => btn.textContent), ['다음 기체', '재시작', '로비']);
  });
});

test('spectator CSS scopes hiding away from #hud-overlay and configures #flight-ui', async () => {
  const hudCss = await readFile(new URL('../src/styles/hud-and-modals.css', import.meta.url), 'utf8');
  const layoutCss = await readFile(new URL('../src/styles/flight-layout.css', import.meta.url), 'utf8');

  assert.doesNotMatch(hudCss, /body\.squadron-spectating\s+#hud-overlay/);
  assert.doesNotMatch(hudCss, /\.squadron-spectator\b/);
  assert.match(layoutCss, /body\.squadron-spectating\s+:is\(/);
  assert.match(layoutCss, /body\.squadron-spectating\s+\.flight-ui\s*\{/);
  assert.match(layoutCss, /\.spectator-panel\s*\{/);
  assert.doesNotMatch(layoutCss.match(/body\.squadron-spectating\s+:is\([^)]*\)/)?.[0] ?? '', /#hud-view/,
    'scene contact markers keep their HUD canvas in spectator mode');
  const hiddenItems = layoutCss.match(/body\.squadron-spectating\s+:is\([\s\S]*?\n\)/)?.[0] ?? '';
  assert.doesNotMatch(hiddenItems, /\.flight-toolbar|(?:^|[\s,])#camera-strip|\.hud-top-actions/,
    'spectator mode reuses the existing camera toolbar, top actions, and mute control');
  assert.match(hiddenItems, /\.flight-strip-panel:not\(#camera-strip\)/,
    'spectator mode hides non-camera strip panels while allowing #camera-strip to open');
  assert.doesNotMatch(hiddenItems, /\.demo-pill-btn/,
    'a minimized spectator mission banner remains reopenable');
});

test('spectator mission banner never scrolls and keeps the status line visible', async () => {
  const layoutCss = await readFile(new URL('../src/styles/flight-layout.css', import.meta.url), 'utf8');

  const spectatorBannerRules = layoutCss.match(
    /body\.squadron-spectating \.flight-ui-card\.mission-banner-card[\s\S]*?(?=\n\S)/g,
  ) ?? [];
  assert.ok(spectatorBannerRules.length >= 2, 'spectator mission banner has dedicated layout rules');
  assert.match(spectatorBannerRules.join('\n'), /max-height:\s*none/,
    'the planner must not clip the spectator mission banner');
  assert.match(spectatorBannerRules.join('\n'), /overflow:\s*visible/,
    'the spectator mission banner must not scroll');
  assert.match(layoutCss, /body\.squadron-spectating \.flight-ui-card\.mission-banner-card \.demo-stage-desc\s*\{\s*display:\s*block;\s*\}/,
    'the spectator status line stays visible in compact layouts');
});

test('spectator mode keeps the flight toolbar registered with the viewport planner', async () => {
  const source = await readFile(new URL('../src/ui/FlightPanels.js', import.meta.url), 'utf8');
  const match = source.match(/id: 'flight-toolbar',[\s\S]*?isVisible: (el => [^,]+),\n/);
  assert.ok(match, 'flight toolbar is registered with the viewport planner');
  assert.doesNotMatch(match[0], /squadron-spectating/,
    'planner keeps the toolbar visible in spectator mode so it reserves layout space');
});

test('SquadronSpectator folds into a compact, localized pill without rebuilding dock cards', () => {
  withSpectatorEnv(({ host, storage }) => {
    const planner = new FlightUiPlanner(host);
    const combat = {
      targets: [makeTarget('HELLCAT 1', 'friendly'), makeTarget('ZERO 1', 'hostile')],
      dogfightSightings: new Set(),
    };
    const spectator = new SquadronSpectator({
      flightUi: planner,
      missileCombat: combat,
      gameFlow: { returnToLobby() {} },
    }, {});

    const card = planner.row.children[0];
    const status = spectator.status;
    const next = spectator.next;
    const fold = spectator.fold;
    assert.equal(spectator.card, card);
    assert.equal(spectator.card.classList.contains('spectator-foldable'), true);
    assert.equal(fold.getAttribute('aria-expanded'), 'true');
    assert.equal(fold.children[0].textContent, '▾');
    assert.equal(fold.getAttribute('aria-label'), 'Fold');
    assert.equal(spectator.details.hidden, false);

    fold.click();
    assert.equal(spectator.folded, true);
    assert.equal(spectator.card.classList.contains('is-folded'), true);
    assert.equal(fold.getAttribute('aria-expanded'), 'false');
    assert.equal(fold.getAttribute('aria-label'), 'Unfold');
    assert.equal(planner.row.children[0], card);
    assert.equal(spectator.status, status);
    assert.equal(spectator.next, next);

    setLanguage('ko', storage);
    assert.equal(fold.getAttribute('aria-label'), '펼치기');
    assert.equal(fold.children[0].textContent, '▴');

    fold.click();
    assert.equal(spectator.folded, false);
    assert.equal(spectator.card.classList.contains('is-folded'), false);
    assert.equal(planner.row.children[0], card);

    spectator.dispose();
    assert.equal(spectator.card, null);
  });
});

test('SquadronSpectator target list selector switches between live aircraft and viewpoints and localizes live', () => {
  withSpectatorEnv(({ host, storage }) => {
    const planner = new FlightUiPlanner(host);
    const hellcat = makeTarget('HELLCAT 1', 'friendly', 100);
    const zero = makeTarget('ZERO 1', 'hostile', -200);
    const carrierView = {
      callsign: 'USS Enterprise CV-6',
      faction: 'friendly',
      alive: true,
      viewOnly: true,
      position: new Vector3(500, 24, -300),
      quaternion: new Quaternion(),
    };
    const combat = {
      targets: [hellcat, zero],
      dogfightSightings: new Set(),
    };
    const spectator = new SquadronSpectator({
      flightUi: planner,
      missileCombat: combat,
      gameFlow: { returnToLobby() {} },
    }, {}, { onTakeControl: () => {}, getViewpoints: () => [carrierView] });

    const select = spectator.targetSelect;
    assert.ok(select);
    assert.equal(select.disabled, false);
    assert.deepEqual(
      select.children.map(option => option.textContent),
      ['HELLCAT 1 (Friendly)', 'ZERO 1 (Hostile)', 'USS Enterprise CV-6 (Friendly)'],
    );
    assert.equal(select.value, '0');
    assert.equal(spectator.takeControlBtn.disabled, false);

    // Select the view-only carrier viewpoint from the dropdown
    select.value = '2';
    select.dispatchEvent({ type: 'change', target: select });
    assert.equal(spectator.followed, carrierView);
    assert.equal(spectator.followLabel.textContent, 'Following USS Enterprise CV-6');
    assert.equal(spectator.takeControlBtn.disabled, true);

    const anchor = spectator.refresh(combat);
    assert.equal(anchor.position.x, 500);
    assert.equal(anchor.position.y, 24);
    assert.equal(anchor.position.z, -300);

    assert.equal(spectator.prepareCameraSelection(), hellcat);
    assert.equal(spectator.followed, hellcat, 'camera input leaves a fixed viewpoint for a live aircraft anchor');
    assert.equal(select.value, '0');

    select.value = '2';
    select.dispatchEvent({ type: 'change', target: select });

    // Live localization updates option labels and aria-label
    setLanguage('ko', storage);
    assert.equal(select.getAttribute('aria-label'), '추적 대상');
    assert.deepEqual(
      select.children.map(option => option.textContent),
      ['HELLCAT 1 (아군)', 'ZERO 1 (적군)', 'USS Enterprise CV-6 (아군)'],
    );

    // Removing a dead aircraft updates the list while preserving viewpoint selection
    zero.alive = false;
    spectator.refresh(combat);
    assert.equal(spectator.followed, carrierView);
    assert.equal(select.children.length, 2);
    assert.equal(select.value, '1');

    spectator.dispose();
    assert.equal(spectator.targetSelect, null);
  });
});


test('unarmed bombers stay active and available for takeover until they withdraw', () => {
  withSpectatorEnv(({ host }) => {
    const fighter = makeTarget('BLUE 1', 'friendly', 50);
    const bomber = makeTarget('RED 1', 'hostile', -50);
    bomber.bomber = {};
    delete bomber.dogfightCannon;
    const combat = { targets: [fighter, bomber], dogfightSightings: new Set() };
    const sim = { flightUi: new FlightUiPlanner(host), missileCombat: combat };
    const selected = [];
    const spectator = new SquadronSpectator(sim, {}, { onTakeControl: target => selected.push(target) });
    spectator.refresh(combat);
    assert.equal(spectator.finished, false);
    assert.equal(spectator.cycleFollowed(), bomber);
    spectator.takeControlBtn.click();
    assert.deepEqual(selected, [bomber]);
    bomber.damage = 0.8;
    spectator.refresh(combat);
    assert.equal(spectator.finished, true);
    spectator.dispose();
  });
});

test('SquadronSpectator.prepareCameraSelection leaves fixed vessel views for raid aircraft when no defenders are airborne', () => {
  withSpectatorEnv(({ host }) => {
    const raidAircraft = {
      callsign: 'D3A 1',
      aircraftId: 'd3a1-val',
      faction: 'hostile',
      viewOnly: true,
      fixedView: false,
      alive: true,
      position: new Vector3(0, 400, 1200),
      quaternion: new Quaternion(),
    };
    const carrierView = {
      callsign: 'USS Enterprise CV-6',
      viewOnly: true,
      fixedView: true,
      alive: true,
      position: new Vector3(0, 24, 0),
      quaternion: new Quaternion(),
    };
    const combat = { targets: [], dogfightSightings: new Set() };
    const sim = { flightUi: new FlightUiPlanner(host), missileCombat: combat, gameFlow: { returnToLobby() {} } };
    const spectator = new SquadronSpectator(sim, {}, {
      getViewpoints: () => [raidAircraft, carrierView],
    });

    spectator.setFollowed(carrierView);
    assert.equal(spectator.prepareCameraSelection(), raidAircraft,
      'leaves a fixed vessel viewpoint for a non-fixed raid aircraft when no combat targets are alive');
    assert.equal(spectator.prepareCameraSelection(), raidAircraft,
      'keeps an already non-fixed raid aircraft viewpoint on camera selection');
    spectator.dispose();
  });
});
