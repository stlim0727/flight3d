import test from 'node:test';
import assert from 'node:assert/strict';
import { Quaternion, Vector3 } from 'three';
import { FlightUiPlanner } from '../src/ui/FlightUiPlanner.js';
import { SquadronSpectator } from '../src/ui/SquadronSpectator.js';
import { SpectatorCadView } from '../src/cameras/SpectatorCadView.js';
import { AirToAirMissileSystem, BanditTarget } from '../src/weapons/AirToAirMissileSystem.js';
import { BanditFlightModel } from '../src/weapons/BanditFlightModel.js';
import { buildGunSpec, M61A1_VULCAN, VulcanCannon } from '../src/weapons/VulcanCannon.js';
import { presentCombatEvent } from '../src/weapons/combatPresentation.js';
import { SquadronDogfightPilot } from '../src/persona/SquadronDogfight.js';
import { getLanguage, setLanguage } from '../src/i18n/index.js';
import { FlightRecorder } from '../src/core/FlightRecorder.js';
import { ReplayRecorder } from '../src/core/ReplayRecorder.js';
import { FLOW } from '../src/ui/GameFlowController.js';
import { createAddonScenarioDriver } from '../src/addons/addonScenarioDriver.js';
import { SimulatorClass } from './helpers/simulatorClass.js';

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
    prepend(node) { this.insertBefore(node, this.children[0]); }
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

function withSpectatorEnv(fn) {
  const prevRo = globalThis.ResizeObserver;
  const prevDoc = globalThis.document;
  const prevLang = getLanguage();
  const storage = { setItem() {} };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  try {
    setLanguage('en', storage);
    const { doc, host } = createDomStub();
    globalThis.document = doc;
    return fn({ doc, host, storage });
  } finally {
    globalThis.ResizeObserver = prevRo;
    globalThis.document = prevDoc;
    setLanguage(prevLang, storage);
  }
}

function makeStubTarget(callsign, faction, aircraftId = 'f6f-hellcat', alive = true) {
  return {
    id: Math.random(),
    callsign,
    faction,
    aircraftId,
    alive,
    damage: 0,
    dogfightCannon: { rounds: 100, bullets: [] },
    position: new Vector3(0, 1850, 0),
    velocity: new Vector3(-90, 0, 0),
    quaternion: new Quaternion(),
  };
}

test('SquadronSpectator suppresses built-in controls panel when mountControlsPanel is false and restores fallback on demand', () => {
  withSpectatorEnv(({ doc, host }) => {
    const planner = new FlightUiPlanner(host);
    const f1 = makeStubTarget('HELLCAT 1', 'friendly', 'f6f-hellcat');
    const h1 = makeStubTarget('ZERO 1', 'hostile', 'a6m2-zero');
    const combat = {
      targets: [f1, h1],
      dogfightSightings: new Set(['friendly']),
    };
    const taken = [];
    const banner = {
      style: {},
      classList: { toggle() {} },
    };
    const takeControlButton = doc.createElement('button');
    takeControlButton.style = {};
    const sim = {
      flightUi: planner,
      missileCombat: combat,
      demoDirector: {
        flightUi: planner,
        bannerEl: banner,
        titleEl: doc.createElement('div'),
        descEl: doc.createElement('div'),
        badgeTextEl: doc.createElement('span'),
        skipBtn: takeControlButton,
        openBtn: Object.assign(doc.createElement('button'), { style: {} }),
      },
      canTakeControlOfAircraft: id => id === 'f6f-hellcat',
      fly() {},
      gameFlow: { returnToLobby() {} },
    };

    const spectator = new SquadronSpectator(sim, {
      title: 'Midway 4v4 Dogfight',
      formations: [
        { id: 'hellcat', faction: 'friendly', aircraftId: 'f6f-hellcat' },
        { id: 'zero', faction: 'hostile', aircraftId: 'a6m2-zero' },
      ],
    }, {
      mountControlsPanel: false,
      onTakeControl: target => taken.push(target.callsign),
    });

    assert.equal(doc.body.classList.contains('squadron-spectating'), true);
    assert.equal(planner.row.children.length, 1);
    assert.equal(planner.bottomCenter.children.length, 0);
    assert.equal(takeControlButton.textContent, 'Take control');
    assert.equal(takeControlButton.disabled, false);
    spectator.refresh(combat);

    const obsEn = spectator.getObservation('en');
    assert.equal(obsEn.locale, 'en');
    assert.equal(obsEn.followed.callsign, 'HELLCAT 1');
    assert.equal(obsEn.followed.canTakeControl, true);
    assert.equal(obsEn.friendlySpotted, true);

    assert.equal(spectator.cycleFollowed(), h1);
    const obsZero = spectator.getObservation('ko');
    assert.equal(obsZero.followed.callsign, 'ZERO 1');
    assert.equal(obsZero.followed.canTakeControl, false);
    assert.equal(takeControlButton.disabled, true);

    // Fallback restores the built-in controls while preserving the shared banner action.
    spectator.enableDefaultControlsPanel();
    assert.equal(planner.row.children.length, 2);
    assert.equal(spectator.cycleFollowed(), f1);
    assert.equal(takeControlButton.disabled, false);
    sim.demoDirector.missionDialogueAction();
    assert.deepEqual(taken, ['HELLCAT 1']);

    spectator.dispose();
  });
});

test('AirToAirMissileSystem removeTarget preserves remaining targets cleanly and post-takeover combat targets human player by faction', () => {
  const combat = new AirToAirMissileSystem();
  const f16a = new BanditTarget({
    callsign: 'FRIEND 1',
    position: new Vector3(0, 1850, 0),
    velocity: new Vector3(0, 0, -150),
    aircraftId: 'F16',
    faction: 'friendly',
    groupId: 'f',
    allowRespawn: false,
  });
  const f16b = new BanditTarget({
    callsign: 'HOSTILE 1',
    position: new Vector3(0, 1850, -350),
    velocity: new Vector3(0, 0, -150),
    aircraftId: 'F16',
    faction: 'hostile',
    groupId: 'h',
    allowRespawn: false,
  });

  const persona = {
    aircraftId: 'a6m2-zero',
    stallSpeedKnots: 78,
    reactionSec: { nominal: 0.4, startleMaximum: 1 },
    perception: { opticalRangeM: 5500, opticalBearingErrorDeg: 2, contactTtlSec: 1.4 },
    control: { bankLimitDeg: 65, loadLimitG: 6.5, pitchRateLimitDegS: 19, smoothSeconds: 0.18, vibrationRms: 0.035 },
    guidance: { pursuitSpeedOffsetMps: -8, searchSpeedOffsetMps: -8, cruiseStallFactor: 1.65, closingStallFactor: 1.65 },
  };
  f16b.flight = new BanditFlightModel(f16b.position, f16b.velocity);
  f16b.quaternion = f16b.flight.quaternion;
  f16b.pilotPerception = { sample: values => ({ instruments: {
    headingDeg: { mean: values.headingDeg },
    altitudeFt: { mean: values.altitudeFt },
    iasKnots: { mean: values.iasKnots },
  } }) };
  f16b.dogfightKey = 1;
  f16b.dogfight = new SquadronDogfightPilot(persona, 0, 11, 0, 1850, 150, new Vector3());

  combat.addTarget(f16a);
  combat.addTarget(f16b);
  combat.selectTarget(f16b);
  assert.equal(combat.removeTarget(f16a), true);
  assert.equal(combat.targets.length, 1);
  assert.equal(combat.selectedTarget(), f16b);

  // Friendly human ahead of hostile AI pilot gets visually spotted by hostile AI.
  const dt = 1 / 120;
  const activeWorldFriendly = {
    active: true,
    playerFaction: 'friendly',
    position: new Vector3(0, 1850, -700),
    velocity: new Vector3(0, 0, -150),
    quaternion: new Quaternion(),
    onGround: false,
    terrainHeight: () => 0,
  };
  for (let i = 0; i < 600; i++) combat.update(dt, activeWorldFriendly);
  assert.equal(combat.dogfightSightings.has('hostile'), true);
  assert.equal(f16b.dogfight.lastContact?.key, -1);

  // If player took over a hostile aircraft, player's cannon targets friendly faction instead.
  combat.reset();
  const friendlyTarget = new BanditTarget({
    callsign: 'HELLCAT 2',
    position: new Vector3(0, 1850, -200),
    velocity: new Vector3(0, 0, -90),
    aircraftId: 'F16',
    faction: 'friendly',
    allowRespawn: false,
  });
  const wingmanZero = new BanditTarget({
    callsign: 'ZERO 2',
    position: new Vector3(0, 1850, -200),
    velocity: new Vector3(0, 0, -90),
    aircraftId: 'F16',
    faction: 'hostile',
    allowRespawn: false,
  });
  combat.addTarget(friendlyTarget);
  combat.addTarget(wingmanZero);
  combat.setGunTrigger(true);
  const events = [];
  for (let i = 0; i < 60; i++) {
    events.push(...combat.update(dt, {
      active: true,
      playerFaction: 'hostile',
      position: new Vector3(0, 1850, 0),
      velocity: new Vector3(0, 0, -120),
      quaternion: new Quaternion(),
      onGround: false,
      terrainHeight: () => 0,
    }));
  }
  assert.ok(friendlyTarget.damage > 0);
  assert.equal(wingmanZero.damage, 0);

  // Opposing AI dogfight gun burst hitting player proxy emits playerGunHit.
  combat.reset();
  const shooter = new BanditTarget({
    callsign: 'ZERO 1',
    position: new Vector3(0, 1850, 0),
    velocity: new Vector3(0, 0, -240),
    aircraftId: 'F16',
    faction: 'hostile',
    groupId: 'h',
    allowRespawn: false,
  });
  shooter.flight = new BanditFlightModel(shooter.position, shooter.velocity);
  shooter.quaternion = shooter.flight.quaternion;
  shooter.pilotPerception = { sample: values => ({ instruments: {
    headingDeg: { mean: values.headingDeg },
    altitudeFt: { mean: values.altitudeFt },
    iasKnots: { mean: values.iasKnots },
  } }) };
  shooter.dogfightKey = 2;
  shooter.dogfight = new SquadronDogfightPilot(persona, 0, 11, 0, 1850, 240, new Vector3());
  shooter.dogfightCannon = new VulcanCannon({ ...M61A1_VULCAN, hitRadiusM: 18 });
  combat.addTarget(shooter);
  const hitEvents = [];
  const targetAheadWorld = {
    active: true,
    playerFaction: 'friendly',
    position: new Vector3(0, 0, -180).applyQuaternion(shooter.quaternion).add(shooter.position),
    velocity: shooter.velocity.clone(),
    quaternion: new Quaternion(),
    onGround: false,
    terrainHeight: () => 0,
  };
  for (let i = 0; i < 360; i++) {
    targetAheadWorld.position
      .set(0, 0, -180)
      .applyQuaternion(shooter.quaternion)
      .add(shooter.position);
    targetAheadWorld.velocity.copy(shooter.velocity);
    hitEvents.push(...combat.update(dt, targetAheadWorld));
  }
  const hitEvent = hitEvents.find(event => event.type === 'playerGunHit' && event.source === 'gun');
  assert.ok(hitEvent);
  assert.equal(hitEvent.integrity, 1);
  assert.equal(hitEvent.normalizedDamage, hitEvent.damage);

  // Player gun hits flow through combat presentation into cumulative damage and AIR crash.
  const sim = Object.assign(Object.create(SimulatorClass.prototype), {
    isCrashed: false,
    playerDamage: 0,
    position: new Vector3(0, 1850, 0),
    linearVelocity: new Vector3(0, 0, -180),
    telemetry: { iasKnots: 350 },
    cameraSystem: { trauma: 0, addTrauma(amount) { this.trauma += amount; } },
    crashes: [],
    triggerCrash(result, vel) {
      this.isCrashed = true;
      this.crashResult = result;
      this.crashes.push({ result, vel });
    },
  });
  for (let i = 0; i < 4; i++) {
    assert.equal(presentCombatEvent({
      type: 'playerGunHit',
      source: 'gun',
      damage: 25,
      integrity: 100,
      normalizedDamage: 0.25,
      position: new Vector3(1, 2, 3),
    }, { onPlayerGunHit: ev => sim.applyPlayerCombatDamage(ev) }), 'playerGunHit');
  }
  assert.equal(sim.playerDamage, 1);
  assert.equal(sim.isCrashed, true);
  assert.equal(sim.crashResult.type, 'AIR');
  assert.ok(sim.cameraSystem.trauma > 0);
});

test('VulcanCannon and takeControlOfSpectatedAircraft preserve per-mount ammo and target damage across aircraft swap', () => {
  const combat = new AirToAirMissileSystem();
  const target = new BanditTarget({
    callsign: 'ZERO 3',
    position: new Vector3(10, 1850, -50),
    velocity: new Vector3(0, 0, -170),
    aircraftId: 'a6m2-zero',
    faction: 'hostile',
    groupId: 'zero',
    allowRespawn: false,
  });
  target.quaternion = new Quaternion();
  target.damage = 0.42;
  target.dogfightCannon = new VulcanCannon(buildGunSpec([
    { caliberMm: 7.7, capacity: 500, roundsPerSecond: 15, muzzleOffsets: [[-0.2, 0.4, -2]] },
    { caliberMm: 20, capacity: 60, roundsPerSecond: 10, muzzleOffsets: [[2, -0.1, -1]] },
  ]));
  target.dogfightCannon.applyAmmoState({ mountRounds: [125, 0] });
  combat.addTarget(target);

  const playerSpec = buildGunSpec([
    { caliberMm: 7.7, capacity: 500, roundsPerSecond: 15, muzzleOffsets: [[-0.2, 0.4, -2]] },
    { caliberMm: 20, capacity: 60, roundsPerSecond: 10, muzzleOffsets: [[2, -0.1, -1]] },
  ]);
  const sim = Object.assign(Object.create(SimulatorClass.prototype), {
    currentAircraftId: 'f6f-hellcat',
    activeAirport: 'coastal',
    lastPresetType: 'preset',
    flightRecorder: new FlightRecorder(),
    replayRecorder: new ReplayRecorder(),
    missileCombat: combat,
    squadronSpectator: { followed: target, disposed: false, dispose() { this.disposed = true; } },
    isCrashed: false,
    position: new Vector3(),
    quaternion: new Quaternion(),
    linearVelocity: new Vector3(),
    angularVelocity: new Vector3(1, 2, 3),
    aircraft: { group: { visible: false, position: new Vector3(), quaternion: new Quaternion() } },
    canTakeControlOfAircraft: () => true,
    setAircraft(nextId) {
      this.currentAircraftId = nextId;
      this.missileCombat.cannon.setSpec(playerSpec);
    },
    showToast() {},
  });
  sim.beginFlightRecording();
  assert.equal(sim.replayRecorder.metadata.aircraft, 'f6f-hellcat');

  assert.equal(sim.takeControlOfSpectatedAircraft(), true);
  assert.equal(sim.currentAircraftId, 'a6m2-zero');
  assert.equal(sim.playerFaction, 'hostile');
  assert.equal(sim.playerDamage, 0.42);
  assert.equal(sim.flightRecorder.metadata.aircraft, 'a6m2-zero');
  assert.equal(sim.replayRecorder.metadata.aircraft, 'a6m2-zero');
  assert.equal(sim.missileCombat.cannon.rounds, 125);
  assert.deepEqual(sim.missileCombat.cannon.getAmmoState(), { rounds: 125, mountRounds: [125, 0] });

  // Scalar depleted state clamps cleanly to 0 and marks cannon empty.
  sim.missileCombat.cannon.applyAmmoState({ rounds: 0 });
  assert.equal(sim.missileCombat.cannon.rounds, 0);
  assert.equal(sim.missileCombat.cannon._emptyNotified, true);
});

test('non-dogfight scenario UI controller receives advancing ticks even when dogfightTick is 0', async () => {
  const seenTicks = [];
  const sim = {
    currentAircraftId: 'F16',
    gameFlow: { state: FLOW.FLIGHT },
    demoDirector: {},
    totalSimTime: 10,
    missileCombat: new AirToAirMissileSystem(),
    flightUi: { setPanels() {} },
  };
  const driver = createAddonScenarioDriver(sim, {
    loadUiController: async () => ({
      create: () => ({}),
      async step(_h, tick) {
        seenTicks.push(tick);
        return null;
      },
      async event() { return null; },
      snapshot() { return {}; },
      restore() {},
      dispose() {},
    }),
  });
  const scenario = {
    id: 'non-dogfight',
    title: 'Non-dogfight',
    flightUi: [],
    objectives: [{ id: 'survive', type: 'survive', durationSec: 60 }],
    events: [],
    uiController: {
      abiVersion: 1,
      kind: 'scenario-flight-ui',
      capabilities: ['flightUi.panel.set'],
      url: 'https://packs.example/ui.js',
      sha256: 'a'.repeat(64),
    },
  };

  driver.start({}, scenario);
  await new Promise(resolve => setTimeout(resolve, 10));
  driver.syncUi(true);
  driver.update(0.5);
  driver.syncUi();
  driver.update(0.5);
  driver.syncUi();
  await new Promise(resolve => setTimeout(resolve, 10));
  driver.stop();

  assert.equal(seenTicks[0], 0);
  assert.ok(seenTicks.some(tick => tick >= 60));
  assert.ok(seenTicks.some(tick => tick >= 120));
});

test('spectator scenarios do not show a duplicate mission banner', () => {
  const panels = [];
  const sim = {
    currentAircraftId: 'F16',
    gameFlow: { state: FLOW.FLIGHT },
    demoDirector: {},
    totalSimTime: 10,
    missileCombat: new AirToAirMissileSystem(),
    flightUi: { setPanels: (owner, list) => panels.push([owner, list]) },
    aircraft: { group: { visible: true } },
    cameraSystem: { setMode() {} },
    inputCoordinator: { updateInputBlocked() {} },
  };
  const driver = createAddonScenarioDriver(sim);
  const scenario = {
    id: 'carrier-defense',
    title: 'USS Enterprise Carrier Defense',
    spectator: true,
    formations: [
      { id: 'f6f', faction: 'friendly', aircraftId: 'f6f-hellcat' },
      { id: 'a6m', faction: 'hostile', aircraftId: 'a6m2-zero' },
    ],
    objectives: [{ id: 'survive', type: 'survive', durationSec: 60 }],
    events: [{ type: 'complete', objectiveId: 'survive' }],
  };
  driver.start({}, scenario);
  driver.update(0.5);
  driver.stop();
  assert.equal(panels.filter(([owner, list]) => owner === 'mission-banner' && list?.length).length, 0,
    'spectator panel owns the mission status');
});

test('spectator panel can render a routed script action', () => {
  withSpectatorEnv(({ doc, host }) => {
    const planner = new FlightUiPlanner(host);
    const combat = { targets: [], dogfightSightings: new Set() };
    let invoked = null;
    const spectator = new SquadronSpectator({ flightUi: planner, missileCombat: combat, gameFlow: { returnToLobby() {} }, fly() {} }, {}, {
      onAction: action => { invoked = action; },
    });
    spectator.setActions([{ text: 'Order cover (2)', action: 'raid.cover' }]);
    const button = spectator.actionButtons[0];
    assert.equal(button.hidden, false);
    assert.equal(button.textContent, 'Order cover (2)');
    button.listeners.get('click')[0]();
    assert.deepEqual(invoked, { text: 'Order cover (2)', action: 'raid.cover' });
    spectator.dispose();
  });
});

test('CAD view is no longer mounted in the spectator dock because it is a camera view mode', () => {
  withSpectatorEnv(({ host }) => {
    const planner = new FlightUiPlanner(host);
    const spectator = new SquadronSpectator({ flightUi: planner, cadView: {} }, {}, { mountControlsPanel: false });
    assert.equal(planner.owners.get('spectator')?.has('spectator-cad-control') ?? false, false);
    spectator.dispose();
  });
});

test('the shared CAD camera shows the player in ordinary demos and hides it while spectating', () => {
  const rendered = [];
  const sim = {
    cadView: { active: true, render: (...args) => { rendered.push(args); return true; } },
    cadPlayer: { callsign: 'PLAYER' },
    gameFlow: { state: 'flight' },
    currentAircraftId: 'C172',
    position: new Vector3(12, 34, 56),
    quaternion: new Quaternion(),
    missileCombat: { elapsed: 6, cannon: { bullets: [] } },
    addonVessels: { vessels: [{ id: 'carrier' }] },
    totalSimTime: 20,
  };
  const render = SimulatorClass.prototype.renderCadView;
  assert.equal(render.call(sim, null), true);
  assert.deepEqual(rendered[0], [sim.missileCombat, sim.addonVessels.vessels, {
    player: {
      callsign: 'PLAYER', aircraftId: 'C172', faction: 'friendly',
      position: sim.position, quaternion: sim.quaternion, dogfightCannon: sim.missileCombat.cannon,
    },
    elapsed: 20, aircraft: [],
  }]);
  const attacker = { view: { kind: 'raid-aircraft' }, aircraftId: 'd3a1-val' };
  const tower = { view: { kind: 'vessel' } };
  assert.equal(render.call(sim, { getViewpoints: () => [attacker, tower] }), true);
  assert.deepEqual(rendered[1][2], { player: null, aircraft: [attacker], elapsed: 6 });
  sim.gameFlow.state = 'paused';
  assert.equal(render.call(sim, null), true);
  sim.gameFlow.state = 'lobby';
  assert.equal(render.call(sim, null), false);
  assert.equal(rendered.length, 3);
});

test('recovery scenarios show Take control in mission banner and hand over control, while manual scenarios hide it', () => {
  const makeBannerElements = () => {
    const classes = new Set();
    const toolbar = { append(el) { el.parentNode = this; } };
    const actions = { append(el) { el.parentNode = this; } };
    const skipBtn = {
      style: {},
      disabled: false,
      parentNode: toolbar,
      setAttribute(name, value) { this[name] = value; },
    };
    return {
      bannerEl: {
        style: {},
        querySelector: selector => selector === '.demo-actions' ? actions : null,
        classList: {
          add: name => classes.add(name),
          remove: name => classes.delete(name),
          toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
          contains: name => classes.has(name),
        },
      },
      titleEl: { textContent: '' },
      descEl: { textContent: '' },
      badgeTextEl: { textContent: '' },
      skipBtn,
      toolbar,
      actions,
      openBtn: { style: {} },
      pillTextEl: { textContent: '' },
    };
  };

  let stopReason = null;
  let inputUpdated = 0;
  let synced = 0;
  const sim = {
    currentAircraftId: 'f6f-hellcat',
    gameFlow: { state: FLOW.FLIGHT },
    demoDirector: makeBannerElements(),
    totalSimTime: 10,
    addonScenarioRunner: { start: scenario => ({ scenario }), stop() {}, active: true },
    pilotArena: {
      active: true,
      preparing: false,
      record: { pilotKind: 'ai' },
      stop: reason => { stopReason = reason; sim.pilotArena.active = false; },
    },
    pilotMissionStarter: {
      requestManualControl: reason => { stopReason = reason; sim.pilotArena.active = false; return true; },
    },
    flightUi: { setPanels() {}, setElements() {} },
    inputCoordinator: { updateInputBlocked: () => { inputUpdated += 1; } },
    syncFlowUi: () => { synced += 1; },
    showToast() {},
  };
  sim.addonScenarioRunner.start = scenario => { sim.addonScenarioRunner.scenario = scenario; return { scenario }; };
  sim.takeControlOfPilotArena = SimulatorClass.prototype.takeControlOfPilotArena;

  const driver = createAddonScenarioDriver(sim);
  driver.start({}, {
    id: 'cv6-long-final',
    title: 'CV-6 Long Final',
    briefing: 'Establish a steady glide path.',
    recovery: 'carrier-landing-v1',
    objectives: [{ id: 'trap-on-cv6', type: 'land-on-vessel', vesselId: 'tf16-carrier-recovery' }],
  });

  assert.equal(sim.demoDirector.skipBtn.style.display, '');
  assert.equal(sim.demoDirector.skipBtn.disabled, false);
  assert.equal(sim.demoDirector.skipBtn.parentNode, sim.demoDirector.actions);

  sim.demoDirector.missionDialogueAction();
  assert.equal(stopReason, 'player-takeover');
  assert.equal(sim.pilotArena.active, false);
  assert.equal(inputUpdated, 1);
  assert.equal(synced, 1);
  assert.equal(sim.demoDirector.skipBtn.style.display, 'none');

  driver.stop();

  driver.start({}, {
    id: 'manual-free-flight',
    title: 'Manual Sortie',
    briefing: 'Fly manually from the start.',
    objectives: [{ id: 'survive', type: 'survive', durationSec: 60 }],
  });
  assert.equal(sim.demoDirector.skipBtn.style.display, 'none');
  driver.stop();
});

test('SquadronSpectator unifies spectator controls into the single mission banner when bannerEl is present', () => {
  withSpectatorEnv(({ doc, host }) => {
    const planner = new FlightUiPlanner(host);
    const f1 = makeStubTarget('HELLCAT 1', 'friendly', 'f6f-hellcat');
    const h1 = makeStubTarget('ZERO 1', 'hostile', 'a6m2-zero');
    const combat = {
      targets: [f1, h1],
      dogfightSightings: new Set(['friendly']),
      dogfightRadio: [],
    };
    const bannerEl = doc.createElement('div');
    const actionsEl = doc.createElement('div');
    actionsEl.className = 'demo-actions';
    const toolbar = doc.createElement('div');
    const skipBtn = doc.createElement('button');
    toolbar.append(skipBtn);
    bannerEl.append(actionsEl);
    bannerEl.querySelector = selector => (selector === '.demo-actions' ? actionsEl : null);

    const sim = {
      flightUi: planner,
      missileCombat: combat,
      demoDirector: {
        flightUi: planner,
        bannerEl,
        titleEl: doc.createElement('div'),
        descEl: doc.createElement('div'),
        badgeTextEl: doc.createElement('span'),
        skipBtn,
        openBtn: doc.createElement('button'),
      },
      canTakeControlOfAircraft: id => id === 'f6f-hellcat',
      fly() {},
      gameFlow: { returnToLobby() {} },
    };

    const spectator = new SquadronSpectator(sim, {
      title: 'USS Enterprise Carrier Defense',
      formations: [
        { id: 'hellcat', faction: 'friendly', aircraftId: 'f6f-hellcat' },
        { id: 'zero', faction: 'hostile', aircraftId: 'a6m2-zero' },
      ],
    }, {
      mountControlsPanel: true,
      onTakeControl: () => {},
    });

    assert.equal(planner.row.children.length, 1, 'only mission-banner should be mounted in the top row');
    assert.ok(planner.owners.get('mission-banner')?.has('mission-banner'));
    assert.equal(Boolean(planner.owners.get('spectator')?.has('spectator-controls')), false);
    assert.ok(bannerEl.contains(spectator.followLabel));
    assert.ok(bannerEl.contains(spectator.targetSelect));
    assert.equal(spectator.status, null);
    assert.equal(spectator.fold, null);

    spectator.dispose();
    assert.equal(bannerEl.contains(spectator.followLabel), false);
  });
});
