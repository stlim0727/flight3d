import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Object3D, Euler, Quaternion, Vector3 } from 'three';
import { projectHudDirection, hudDirection } from '../src/ui/HudProjection.js';
import { CameraSystem } from '../src/cameras/CameraSystem.js';
import { HudView, HUD_VISUAL_STYLE } from '../src/ui/HudView.js';

const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-6, `${a} ≠ ${b}`);
test('HUD horizon projection follows pitch, roll, heading wrap and field of view', () => {
  const camera = new PerspectiveCamera(60, 16/9, .25, 100000);
  const project = (h,e) => projectHudDirection(hudDirection(h,e),camera,1600,900);
  close(project(0,0).x,800); close(project(0,0).y,450);
  camera.position.set(10000,3000,-50000);
  close(project(0,0).y,450); // Direction projection is translation independent.
  camera.quaternion.setFromEuler(new Euler(10*Math.PI/180,0,0));
  close(project(0,10).y,450);
  assert.ok(project(0,0).y > 450, 'nose up moves real horizon below boresight');
  const narrow = project(0,0).y;
  camera.fov = 90;
  assert.ok(project(0,0).y < narrow, 'wide FOV compresses angular displacement');
  camera.quaternion.setFromEuler(new Euler(0,0,30*Math.PI/180));
  assert.ok(project(10,0).y > project(-10,0).y, 'bank rotates the world horizon');
  camera.quaternion.identity();
  close(project(360,0).x,project(0,0).x);
  assert.equal(project(180,0),null,'behind-eye directions never wrap onto display');
});

test('HUD look, zoom, reset, aircraft changes, cuts and crash recovery', () => {
  const camera = new PerspectiveCamera();
  const system = new CameraSystem(camera,null), aircraft = new Object3D();
  aircraft.position.set(50,800,30);
  aircraft.quaternion.setFromEuler(new Euler(.3,-1,.5));
  aircraft.updateMatrixWorld();
  system.setMode(CameraSystem.MODES.HUD,true);
  const defaultPitch = system.aircraftLookPitch ?? -0.25;
  for (const offset of [[0,.5,-2],[-.39,.85,-12.35]]) {
    system.loadAircraftConfig({cockpit:{captainEyePos:{x:offset[0],y:offset[1],z:offset[2]}}});
    system.applyMouseDelta(1000,50);
    assert.ok(!!system.isLookingAwayFromCenter(), 'look away hides the conformal HUD');
    system.update(.1,aircraft,{pitchDeg:17,rollDeg:29});
    assert.ok(camera.quaternion.angleTo(aircraft.quaternion) > 0.1, 'HUD view moves with look input');
    system.resetLook();
    system.lookPitch = defaultPitch;
    system.showTemporaryView(CameraSystem.MODES.GEAR,3);
    assert.equal(system.setMode(CameraSystem.MODES.CHASE),false);
    system.update(.1,aircraft,{pitchDeg:17,rollDeg:29});
    assert.equal(system.mode,CameraSystem.MODES.HUD);
    assert.ok(!system.isLookingAwayFromCenter(), 'reset restores the forward HUD view');
    const forward = new Vector3(0,0,-1).applyQuaternion(camera.quaternion);
    close(forward.angleTo(new Vector3(0,0,-1).applyQuaternion(aircraft.quaternion)),0);
    const expected = system.cockpitHeadOffset.clone().applyMatrix4(aircraft.matrixWorld);
    close(camera.position.distanceTo(expected),0);
    system.snapToTarget(aircraft);
    close(camera.position.distanceTo(expected),0);
  }
  system.cycleMode(); assert.equal(system.mode,CameraSystem.MODES.CHASE);
  system.setMode(CameraSystem.MODES.HUD,true);
  const wreckage = {target:new Vector3(),radius:10};
  system.beginCrashView(wreckage);
  assert.equal(system.mode,CameraSystem.MODES.CHASE);
  system.endCrashView();
  assert.equal(system.mode,CameraSystem.MODES.HUD);
});

test('HUD zoom narrows the field of view and head look can turn away from forward', () => {
  const camera = new PerspectiveCamera(54);
  const system = new CameraSystem(camera,null), aircraft = new Object3D();
  system.setMode(CameraSystem.MODES.HUD,true);
  assert.equal(system.usesOpticalZoom(), true);
  const baseFov = 54;
  assert.equal(system.zoomOpticalBy(2), true);
  assert.ok(system.applyBaseFov(54) < 40, 'HUD zoom narrows FOV');
  system.resetLook();
  system.setHeadTrackingEnabled(true);
  system.setHeadLook(1.0, 0);
  system.update(.1, aircraft, {});
  assert.ok(system.headLookActive, 'head tracking reaches HUD view');
  assert.ok(!!system.isLookingAwayFromCenter(), 'head look away hides the HUD');
  const forward = new Vector3(0,0,-1).applyQuaternion(camera.quaternion).applyQuaternion(aircraft.quaternion.clone().invert());
  assert.ok(forward.x < -0.5, 'HUD camera follows head yaw');
});

test('conformal HUD stays visible only while looking forward', () => {
  const originalDocument = globalThis.document;
  const originalPixelRatio = globalThis.devicePixelRatio;
  const overlay = { append() {} };
  const body = { classList: { contains: () => false, toggle() {} }, append() {} };
  const createElement = () => ({
    hidden: true,
    style: {},
    setAttribute() {},
    querySelector: () => ({ getContext: () => null }),
  });
  globalThis.document = { getElementById: () => overlay, body, createElement };
  globalThis.devicePixelRatio = 1;
  try {
    const camera = new PerspectiveCamera();
    const system = new CameraSystem(camera, null);
    const view = new HudView({ cameraSystem: system, camera, telemetry: {} });
    const noop = () => {};
    view.ctx = new Proxy({}, { get: (target, key) => (key in target ? target[key] : noop), set: (target, key, value) => { target[key] = value; return true; } });
    view.root.clientWidth = 800;
    view.root.clientHeight = 600;
    system.setMode(CameraSystem.MODES.HUD, true);
    view.update();
    assert.equal(view.root.hidden, false, 'forward HUD is drawn');
    system.lookYaw = 1.0;
    view.update();
    assert.equal(view.root.hidden, true, 'looking away hides the conformal HUD');
    system.resetLook();
    view.update();
    assert.equal(view.root.hidden, false, 'returning forward restores the HUD');
  } finally {
    globalThis.document = originalDocument;
    globalThis.devicePixelRatio = originalPixelRatio;
  }
});

test('boresight reticles vanish when the view turns away instead of sticking to the frame', () => {
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 10000);
  camera.quaternion.identity();
  const view = Object.create(HudView.prototype);
  view.sim = { camera, quaternion: new Quaternion() };
  view._hudForward = new Vector3();
  let lines = [];
  view.ctx = {
    save() {}, restore() {}, beginPath() {}, arc() {}, fill() {}, setLineDash() {},
    moveTo(x, y) { lines.push([x, y]); }, lineTo(x, y) { lines.push([x, y]); },
    stroke() {}, fillText() {},
  };
  assert.ok(view.projectBoresight(800, 600, 6), 'forward boresight is visible');
  lines = [];
  camera.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2 + 0.2);
  assert.equal(view.projectBoresight(800, 600, 6), null, 'behind-eye boresight is hidden');
  view.drawReflectorReticle(800, 600, 1, null);
  view.drawGunSight(800, 600, 1, { rounds: 100, aim: null });
  assert.equal(lines.length, 0, 'off-view reticles are not drawn');
  camera.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), 0.5);
  assert.ok(view.projectBoresight(800, 600, 6), 'boresight inside the frame stays conformal');
  lines = [];
  view.drawReflectorReticle(800, 600, 1, null);
  view.drawGunSight(800, 600, 1, { rounds: 100, aim: null });
  assert.ok(lines.length > 0, 'off-center boresight is not pinned to screen center');
});

test('conformal HUD uses subtle translucency and thinner strokes', () => {
  const originalDocument = globalThis.document;
  const originalPixelRatio = globalThis.devicePixelRatio;
  const overlay = { append() {} };
  const body = { classList: { contains: () => false, toggle() {} }, append() {} };
  const createElement = () => ({
    hidden: true,
    style: {},
    setAttribute() {},
    querySelector: () => ({ getContext: () => null }),
  });
  globalThis.document = { getElementById: () => overlay, body, createElement };
  globalThis.devicePixelRatio = 1;
  try {
    const camera = new PerspectiveCamera(60, 390 / 844, 0.25, 100000);
    const system = new CameraSystem(camera, null);
    const view = new HudView({
      cameraSystem: system,
      camera,
      quaternion: new Quaternion(),
      telemetry: { iasKnots: 199, altitudeFt: 804, vsiFpm: -400, headingDeg: 358 },
    });
    const strokeRecords = [];
    const stateStack = [];
    const ctxState = { globalAlpha: 1, lineWidth: 1, strokeStyle: '', fillStyle: '', font: '', shadowBlur: 0 };
    const noop = () => {};
    view.ctx = new Proxy(ctxState, {
      get(target, key) {
        if (key === 'save') return () => stateStack.push({ ...target });
        if (key === 'restore') return () => Object.assign(target, stateStack.pop() || {});
        if (key === 'stroke' || key === 'strokeRect') {
          return () => strokeRecords.push({ op: key, alpha: target.globalAlpha, lineWidth: target.lineWidth });
        }
        return key in target ? target[key] : noop;
      },
      set(target, key, value) { target[key] = value; return true; },
    });
    view.root.clientWidth = 390;
    view.root.clientHeight = 844;
    system.setMode(CameraSystem.MODES.HUD, true);
    view.update();

    assert.ok(strokeRecords.length > 10, 'draws conformal HUD symbology');
    assert.ok(HUD_VISUAL_STYLE.flightAlpha <= 0.7, 'base HUD opacity stays translucent');
    assert.ok(HUD_VISUAL_STYLE.lineWidth <= 1.1, 'base HUD stroke stays thin');
    assert.ok(strokeRecords.every(r => r.alpha <= 0.8), 'all HUD strokes remain translucent');
    assert.ok(strokeRecords.every(r => r.lineWidth <= 1.1), 'all HUD strokes stay thin');
    // Only the two compact readout boxes use strokeRect; tape rails are open-sided paths.
    assert.equal(strokeRecords.filter(r => r.op === 'strokeRect').length, 2);
  } finally {
    globalThis.document = originalDocument;
    globalThis.devicePixelRatio = originalPixelRatio;
  }
});
