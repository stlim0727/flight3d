import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { HudView } from '../src/ui/HudView.js';
import { CameraSystem } from '../src/cameras/CameraSystem.js';

test('target symbols follow line of sight across viewport exits, rear view and re-entry', () => {
  const labels = [], locators = [];
  const ctx = new Proxy({}, { get: (_, key) => key === 'fillText'
    ? (...args) => labels.push(args) : () => {} });
  const hud = Object.assign(Object.create(HudView.prototype), {
    ctx, sim: { camera: new PerspectiveCamera(60, 16 / 9), quaternion: new Quaternion() },
    _hudInverse: new Quaternion(), _hudPoint: new Vector3(), _hudForward: new Vector3(),
    drawGunSight() {}, drawRwr() {}, drawTargetLocator(screen) { locators.push(screen); },
  });
  const target = { callsign: 'BANDIT', position: new Vector3() };
  const state = { selectedTarget: target, rangeM: 1000, remaining: 0, total: 0, splash: 0 };
  for (const locked of [false, true]) {
    state.locked = locked;
    for (const [x, y, z, visible] of [[0, 0, -100, true], [100, 0, -100, true],
      [110, 0, -100, false], [0, 80, -100, false], [0, -80, -100, false],
      [0, 0, 100, false], [0, 0, -100, true]]) {
      labels.length = locators.length = 0;
      target.position.set(x, y, z);
      hud.drawCombat(1600, 900, 1, state, true);
      const label = labels.find(([text]) => text.startsWith('BANDIT'));
      assert.equal(Boolean(label), visible, `${x},${y},${z}, locked=${locked}`);
      assert.equal(locators.length, visible ? 0 : 1);
      if (visible) assert.equal(label[1], hud.projectWorld(target.position, 1600, 900).x);
    }
  }
});

test('offscreen locator points toward projected elevation as well as azimuth', () => {
  const rotations = [];
  const hud = Object.assign(Object.create(HudView.prototype), {
    ctx: new Proxy({}, { get: (_, key) => key === 'rotate' ? a => rotations.push(a) : () => {} }),
  });
  for (const [x, y, expected] of [[800, -100, 0], [1700, 450, Math.PI / 2],
    [800, 1000, Math.PI], [-100, 450, -Math.PI / 2]]) {
    hud.drawTargetLocator({ x, y, behind: false, angle: 0 }, 1600, 900, 1, {}, 'red');
    assert.equal(rotations.at(-1), expected);
  }
});

test('offscreen locator respects the 15 km distance radius', () => {
  const locators = [];
  const hud = Object.assign(Object.create(HudView.prototype), {
    ctx: new Proxy({}, { get: () => () => {} }),
    sim: { camera: new PerspectiveCamera(60, 16 / 9), quaternion: new Quaternion() },
    _hudInverse: new Quaternion(), _hudPoint: new Vector3(), _hudForward: new Vector3(),
    drawGunSight() {}, drawRwr() {}, drawTargetLocator(screen) { locators.push(screen); },
  });
  const target = { callsign: 'BANDIT', position: new Vector3(0, 0, 100) }; // offscreen (behind)
  const state = { selectedTarget: target, remaining: 0, total: 0, splash: 0 };

  // Within 15 km -> locator arrow drawn
  state.rangeM = 14900;
  locators.length = 0;
  hud.drawCombat(1600, 900, 1, state, true);
  assert.equal(locators.length, 1, 'draws locator within 15 km');

  // Exactly 15 km -> locator arrow drawn
  state.rangeM = 15000;
  locators.length = 0;
  hud.drawCombat(1600, 900, 1, state, true);
  assert.equal(locators.length, 1, 'draws locator at 15 km boundary');

  // Beyond 15 km -> locator arrow omitted
  state.rangeM = 15001;
  locators.length = 0;
  hud.drawCombat(1600, 900, 1, state, true);
  assert.equal(locators.length, 0, 'omits locator beyond 15 km');
});

test('offscreen locator pads boundary to stay clear of top and bottom UI bars', () => {
  const translations = [];
  const hud = Object.assign(Object.create(HudView.prototype), {
    ctx: new Proxy({}, { get: (_, key) => key === 'translate' ? (x, y) => translations.push({ x, y }) : () => {} }),
  });
  const width = 1600, height = 900, scale = 1;

  // Upwards (toward top bar)
  hud.drawTargetLocator({ x: 800, y: -200, behind: false, angle: 0 }, width, height, scale, {}, 'red');
  const up = translations.at(-1);
  assert.ok(up.y >= 64, `expected y >= 64 (top bar clearance), got ${up.y}`);

  // Downwards (toward bottom toolbar)
  hud.drawTargetLocator({ x: 800, y: 1200, behind: false, angle: Math.PI }, width, height, scale, {}, 'red');
  const down = translations.at(-1);
  assert.ok(down.y <= height - 72, `expected y <= ${height - 72} (bottom toolbar clearance), got ${down.y}`);

  // Left and right edges
  hud.drawTargetLocator({ x: -200, y: 450, behind: false, angle: -Math.PI / 2 }, width, height, scale, {}, 'red');
  const left = translations.at(-1);
  assert.ok(left.x >= 36, `expected x >= 36, got ${left.x}`);

  hud.drawTargetLocator({ x: 1900, y: 450, behind: false, angle: Math.PI / 2 }, width, height, scale, {}, 'red');
  const right = translations.at(-1);
  assert.ok(right.x <= width - 36, `expected x <= ${width - 36}, got ${right.x}`);
});

test('drawTargetLocator directs drawing to arrowCtx on top layer when available', () => {
  let mainCtxUsed = false;
  let arrowCtxUsed = false;
  const hud = Object.assign(Object.create(HudView.prototype), {
    ctx: new Proxy({}, { get: () => () => { mainCtxUsed = true; } }),
    arrowCtx: new Proxy({}, { get: () => () => { arrowCtxUsed = true; } }),
  });
  hud.drawTargetLocator({ x: 800, y: -200, behind: false, angle: 0 }, 1600, 900, 1, {}, 'red');
  assert.equal(arrowCtxUsed, true, 'draws to arrowCtx');
  assert.equal(mainCtxUsed, false, 'does not fall back to mainCtx when arrowCtx is available');
});

test('Configured scenario markers track live contacts, skip the selected target and honor the flight lifecycle', () => {
  const labels = [];
  const ctx = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, rect() {}, stroke() {},
    fillText(label, x, y) { labels.push({ label: label.split('  ')[0], x, y, color: this.fillStyle }); },
  };
  const aircraft = (callsign, faction, x, z, alive = true) => ({
    callsign, faction, alive, position: new Vector3(x, 0, z),
  });
  const ally = aircraft('ALLY', 'friendly', -30, -300);
  const enemy = aircraft('ENEMY', 'hostile', 30, -300);
  const selected = aircraft('SELECTED', 'hostile', 0, -300);
  const vessel = {
    id: 'carrier',
    faction: 'friendly',
    position: { x: 0, y: 0, z: -300 },
    descriptor: { name: 'Enterprise', flightDeck: { heightM: 15 } },
  };
  const sim = {
    activeHudConfig: () => ({
      contactMarkers: {
        friendly: { color: '#33aaee', aircraft: 'corners', vessel: 'rectangle' },
        hostile: { color: '#ee3322', aircraft: 'diamond' },
      },
    }),
    addonScenarioRunner: { scenario: {} },
    gameFlow: { state: 'flight' },
    camera: new PerspectiveCamera(60, 16 / 9),
    missileCombat: {
      targets: [ally, enemy, selected, aircraft('DOWN', 'friendly', 0, -300, false),
        aircraft('REAR', 'hostile', 0, 300), aircraft('OFFSCREEN', 'hostile', 5000, -300)],
    },
    addonVessels: { vessels: [vessel] },
  };
  const hud = Object.assign(Object.create(HudView.prototype), {
    ctx, sim, _hudInverse: new Quaternion(), _hudPoint: new Vector3(), _vesselMarkerPoint: new Vector3(),
  });

  const styles = hud.scenarioContactStyles();
  assert.ok(styles);
  hud.drawScenarioContacts(1600, 900, styles, selected);
  assert.deepEqual(labels.map(({ label, color }) => [label, color]), [
    ['ALLY', '#33aaee'], ['ENEMY', '#ee3322'], ['Enterprise', '#33aaee'],
  ]);
  assert.ok(labels[0].x < 800 && labels[1].x > 800);
  assert.ok(labels[2].y < 450, 'carrier marker is projected at flight-deck height');
  vessel.position.x = 50;
  ally.alive = false;
  labels.length = 0;
  hud.drawScenarioContacts(1600, 900, styles, selected);
  assert.deepEqual(labels.map(({ label }) => label), ['ENEMY', 'Enterprise']);
  assert.ok(labels[1].x > 800, 'carrier marker follows the moving vessel');

  sim.replayDirector = { active: true };
  assert.equal(hud.scenarioContactStyles(), null);
  sim.replayDirector.active = false;
  sim.gameFlow.state = 'lobby';
  assert.equal(hud.scenarioContactStyles(), null);
  sim.gameFlow.state = 'flight';
  sim.activeHudConfig = () => ({});
  assert.equal(hud.scenarioContactStyles(), null);
});

test('scenario contact markers show in 3D spectator cameras and disappear in CAD', () => {
  const originalDocument = globalThis.document;
  const originalPixelRatio = globalThis.devicePixelRatio;
  const overlay = { append() {} };
  const bodyClasses = new Set(['squadron-spectating']);
  const body = {
    classList: {
      contains: name => bodyClasses.has(name),
      toggle: (name, force) => force ? bodyClasses.add(name) : bodyClasses.delete(name),
    },
    append() {},
  };
  globalThis.document = {
    getElementById: () => overlay,
    body,
    createElement: () => ({
      hidden: true,
      style: {},
      setAttribute() {},
      querySelector: () => ({ getContext: () => null }),
    }),
  };
  globalThis.devicePixelRatio = 1;
  const camera = new PerspectiveCamera(60, 16 / 9);
  camera.position.set(0, 0, 0);
  const system = new CameraSystem(camera, null);
  const ally = { callsign: 'ALLY', faction: 'friendly', alive: true, position: new Vector3(-30, 0, -300) };
  const enemy = { callsign: 'ENEMY', faction: 'hostile', alive: true, position: new Vector3(30, 0, -300) };
  const sim = {
    cameraSystem: system,
    camera,
    telemetry: {},
    activeHudConfig: () => ({ contactMarkers: {
      friendly: { color: '#60a5fa', aircraft: 'corners' },
      hostile: { color: '#ff6b57', aircraft: 'diamond' },
    } }),
    addonScenarioRunner: { scenario: {} },
    gameFlow: { state: 'flight' },
    cadView: { active: false },
    missileCombat: { targets: [ally, enemy] },
    addonVessels: { vessels: [] },
  };
  const view = new HudView(sim);
  const labels = [];
  const noop = () => {};
  view.ctx = new Proxy({ fillText: label => labels.push(label) }, {
    get: (target, key) => (key in target ? target[key] : noop),
  });
  view.root.clientWidth = 1600;
  view.root.clientHeight = 900;

  try {
    for (const mode of [CameraSystem.MODES.HUD, CameraSystem.MODES.CHASE, CameraSystem.MODES.TOWER]) {
      system.setMode(mode, true);
      view.update();
      assert.equal(view.root.hidden, false, `contact markers stay visible in ${mode}`);
      assert.equal(bodyClasses.has('hud-camera-mode'), false, `conformal HUD stays off in ${mode}`);
    }
    assert.ok(labels.some(label => label.startsWith('ENEMY')));
    labels.length = 0;
    sim.cadView.active = true;
    for (const state of ['flight', 'paused']) {
      sim.gameFlow.state = state;
      view.update();
      assert.equal(view.root.hidden, true);
      assert.equal(view.arrowCanvas.hidden, true);
      assert.deepEqual(labels, []);
    }
    sim.cadView.active = false;
    sim.gameFlow.state = 'flight';
    view.update();
    assert.equal(view.root.hidden, false);
    assert.ok(labels.some(label => label.startsWith('ENEMY')));
  } finally {
    globalThis.document = originalDocument;
    globalThis.devicePixelRatio = originalPixelRatio;
  }
});

test('minimal markers group nearby aircraft and allow inspection in tower, chase, and player views', () => {
  const target = (callsign, faction, x, z = -300) => ({
    callsign, faction, position: new Vector3(x, 0, z), alive: true,
  });
  const lead = target('LEAD', 'friendly', 0);
  const targets = [
    lead, target('WING', 'friendly', 2), target('RAIDER', 'hostile', 50), target('DISTANT', 'hostile', 0, -10000),
  ];
  const styles = {
    friendly: { color: '#60a5fa', aircraft: 'corners', vessel: 'rectangle' },
    hostile: { color: '#ff6b57', aircraft: 'diamond' },
  };
  const strokes = [];
  const labels = [];
  const ctx = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, rect() {},
    stroke() { strokes.push([this.lineWidth, this.globalAlpha]); },
    fillText(label) { labels.push(label); },
  };
  const tower = { fixedView: true, view: { vesselId: 'enterprise' } };
  const sim = {
    camera: new PerspectiveCamera(70, 390 / 640),
    squadronSpectator: { followed: tower, contactMarkerMode: 'minimal' },
    gameFlow: { state: 'flight' },
    addonScenarioRunner: { scenario: {} },
    activeHudConfig: () => ({ contactMarkers: styles, contactMarkerMode: 'minimal' }),
    missileCombat: { targets },
    addonVessels: { vessels: [{ id: 'enterprise', faction: 'friendly', position: new Vector3(0, 0, -200) }] },
  };
  const hud = Object.assign(Object.create(HudView.prototype), {
    sim, ctx, root: { hidden: false, getBoundingClientRect: () => ({ left: 10, top: 20 }) },
    _hudInverse: new Quaternion(), _hudPoint: new Vector3(), _vesselMarkerPoint: new Vector3(),
  });

  hud.drawScenarioContacts(390, 640, styles);
  assert.deepEqual(strokes, [[1, 0.6], [1, 0.6]]);
  assert.deepEqual(labels, ['2']);
  assert.equal(hud.inspectScenarioContact(205, 340), true);
  assert.equal(sim.squadronSpectator.followed, tower);

  labels.length = 0;
  hud.drawScenarioContacts(390, 640, styles);
  assert.deepEqual(labels, ['LEAD  0.2 NM']);
  assert.equal(hud.inspectScenarioContact(380, 600), true);
  assert.equal(hud.inspectedContact, null);

  sim.squadronSpectator.contactMarkerMode = 'off';
  assert.equal(hud.scenarioContactStyles(), null);
  assert.equal(hud.inspectScenarioContact(205, 340), false);
  sim.squadronSpectator.contactMarkerMode = 'full';
  assert.equal(hud.scenarioContactStyles(), styles);

  sim.squadronSpectator.followed = lead;
  sim.squadronSpectator.contactMarkerMode = 'minimal';
  labels.length = 0;
  hud.drawScenarioContacts(390, 640, styles);
  assert.deepEqual(labels, [], 'the followed aircraft is already identified in the spectator panel');
  assert.equal(hud.inspectScenarioContact(205, 340), true);
  hud.drawScenarioContacts(390, 640, styles);
  assert.deepEqual(labels, ['WING  0.2 NM']);
  assert.equal(sim.squadronSpectator.followed, lead);

  delete sim.squadronSpectator;
  labels.length = 0;
  hud.drawScenarioContacts(390, 640, styles);
  assert.deepEqual(labels, ['2']);
  assert.equal(hud.inspectScenarioContact(380, 600), false, 'empty taps leave regular player controls available');
});
