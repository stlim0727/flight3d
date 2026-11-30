import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CameraSystem } from '../src/cameras/CameraSystem.js';
import { pickGazeTarget } from '../src/cameras/gazeTargetPicker.js';
import { updateControlState } from '../src/ui/FlightPanels.js';
import { computeGazeExitScreenPosition } from '../src/ui/gazeExitOverlay.js';

function createCameraLookingAt(origin, lookAt) {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 10000);
  camera.position.copy(origin);
  camera.lookAt(lookAt);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

test('pickGazeTarget picks a bandit by direct raycast and screen-space proximity', () => {
  const camera = createCameraLookingAt(new THREE.Vector3(0, 100, 0), new THREE.Vector3(0, 100, -500));
  const rect = { left: 0, top: 0, width: 1280, height: 720 };

  const banditMesh = new THREE.Mesh(new THREE.BoxGeometry(6, 3, 10), new THREE.MeshBasicMaterial());
  banditMesh.position.set(0, 100, -200);
  banditMesh.updateMatrixWorld(true);

  // Direct center click
  const directHit = pickGazeTarget({
    clientX: 640,
    clientY: 360,
    rect,
    camera,
    sources: {
      bandits: [{ id: 'b1', label: 'Bandit 1', mesh: banditMesh, getPosition: () => banditMesh.position }],
    },
  });
  assert.equal(directHit?.kind, 'bandit');
  assert.equal(directHit?.label, 'Bandit 1');

  // Slight offset click (within 28px screen radius) on distant bandit without mesh hit
  banditMesh.position.set(0, 100, -1500);
  banditMesh.updateMatrixWorld(true);
  const nearHit = pickGazeTarget({
    clientX: 652,
    clientY: 365,
    rect,
    camera,
    sources: {
      bandits: [{ id: 'b1', label: 'Bandit 1', mesh: banditMesh, getPosition: () => banditMesh.position }],
    },
  });
  assert.equal(nearHit?.kind, 'bandit');
  assert.equal(nearHit?.id, 'b1');

  // Far miss in empty sky returns null
  const miss = pickGazeTarget({
    clientX: 100,
    clientY: 100,
    rect,
    camera,
    sources: {
      bandits: [{ id: 'b1', label: 'Bandit 1', mesh: banditMesh, getPosition: () => banditMesh.position }],
    },
  });
  assert.equal(miss, null);
});

test('pickGazeTarget picks other aircraft and airport buildings, ignoring hidden objects', () => {
  const camera = createCameraLookingAt(new THREE.Vector3(0, 20, 0), new THREE.Vector3(0, 20, -100));
  const rect = { left: 0, top: 0, width: 800, height: 600 };

  const remoteMesh = new THREE.Mesh(new THREE.BoxGeometry(10, 4, 12), new THREE.MeshBasicMaterial());
  remoteMesh.position.set(0, 20, -80);
  remoteMesh.updateMatrixWorld(true);

  const towerMesh = new THREE.Mesh(new THREE.BoxGeometry(12, 40, 12), new THREE.MeshBasicMaterial());
  towerMesh.position.set(0, 20, -140);
  towerMesh.updateMatrixWorld(true);

  const aircraftHit = pickGazeTarget({
    clientX: 400,
    clientY: 300,
    rect,
    camera,
    sources: {
      aircraft: [{ id: 'p2', label: 'Pilot 2', mesh: remoteMesh, getPosition: () => remoteMesh.position }],
      buildings: [{ object: towerMesh, kind: 'tower', label: 'Control Tower' }],
    },
  });
  assert.equal(aircraftHit?.kind, 'aircraft');
  assert.equal(aircraftHit?.label, 'Pilot 2');

  // Hide remote aircraft -> click hits the airport tower behind it
  remoteMesh.visible = false;
  const towerHit = pickGazeTarget({
    clientX: 400,
    clientY: 300,
    rect,
    camera,
    sources: {
      aircraft: [{ id: 'p2', label: 'Pilot 2', mesh: remoteMesh, getPosition: () => remoteMesh.position }],
      buildings: [{ object: towerMesh, kind: 'tower', label: 'Control Tower' }],
    },
  });
  assert.equal(towerHit?.kind, 'tower');
  assert.equal(towerHit?.label, 'Control Tower');
  assert.ok(towerHit?.position instanceof THREE.Vector3);
});

test('CameraSystem triggers onGazeClick on click without drag, tracks target, and exits on resetLook', () => {
  const listeners = {};
  const winListeners = {};
  const prevWin = globalThis.window;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (type, fn) => { winListeners[type] = fn; },
  };
  try {
    const dom = {
      style: {},
      addEventListener: (type, fn) => { listeners[type] = fn; },
    };
    const cam = new CameraSystem(new THREE.PerspectiveCamera(), dom);
    cam.setMode(CameraSystem.MODES.COCKPIT, true);

    const clicks = [];
    cam.onGazeClick = (x, y) => clicks.push({ x, y });

    // Short click triggers onGazeClick
    listeners.mousedown({ button: 0, clientX: 500, clientY: 300, target: dom });
    winListeners.mouseup({ button: 0, clientX: 502, clientY: 301, target: dom });
    assert.deepEqual(clicks, [{ x: 502, y: 301 }]);

    // Drag (>6px) does not trigger onGazeClick, even if returning to start before mouseup
    listeners.mousedown({ button: 0, clientX: 500, clientY: 300, target: dom });
    winListeners.mousemove({ clientX: 540, clientY: 300, target: dom });
    winListeners.mouseup({ button: 0, clientX: 501, clientY: 300, target: dom });
    assert.equal(clicks.length, 1);

    // Gaze target tracking in update()
    let alive = true;
    const targetPos = new THREE.Vector3(120, 40, -300);
    cam.setGazeTarget({
      kind: 'tower',
      label: 'Control Tower',
      getPosition: () => (alive ? targetPos : null),
    });
    assert.equal(cam.isGazeActive(), true);
    assert.equal(cam.getGazeTargetLabel(), 'Control Tower');

    const aircraft = new THREE.Object3D();
    aircraft.updateMatrixWorld(true);
    const state = { speed: 60, velocity: new THREE.Vector3(0, 0, -60) };
    cam.update(1 / 60, aircraft, state);
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.camera.quaternion);
    const toTarget = targetPos.clone().sub(cam.camera.position).normalize();
    assert.ok(forward.dot(toTarget) > 0.3, 'gaze assist keeps the clicked target reachable');
    assert.ok(cam.gazeOffset.angleTo(new THREE.Quaternion()) <= THREE.MathUtils.degToRad(10) + 1e-6, 'gaze assist stays bounded');

    // Switching camera mode preserves active gaze
    cam.setMode(CameraSystem.MODES.CHASE, true);
    assert.equal(cam.isGazeActive(), true);

    // Explicit resetLook() exits gaze
    cam.resetLook();
    assert.equal(cam.isGazeActive(), false);

    // Target disappearing releases gaze automatically
    cam.setGazeTarget({
      kind: 'bandit',
      label: 'Bandit 1',
      getPosition: () => (alive ? targetPos : null),
    });
    alive = false;
    cam.update(1 / 60, aircraft, state);
    assert.equal(cam.isGazeActive(), false);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test('updateControlState synchronizes btn-gaze-exit visibility and target-adjacent position', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const resetBtn = { hidden: true, setAttribute: () => {} };
  const arrowIcon = { style: { transform: '' } };
  const gazeExitBtn = { hidden: true, style: { left: '', top: '' }, offsetWidth: 28, offsetHeight: 28 };
  const map = new Map([
    ['btn-reset-pov', resetBtn],
    ['pov-arrow-icon', arrowIcon],
    ['btn-gaze-exit', gazeExitBtn],
  ]);
  globalThis.document = {
    getElementById: (id) => map.get(id) || null,
    body: { classList: { contains: () => false } },
  };
  globalThis.window = { innerWidth: 1280, innerHeight: 720, addEventListener: () => {} };
  try {
    const threeCam = createCameraLookingAt(new THREE.Vector3(0, 10, 100), new THREE.Vector3(0, 10, 0));
    const cam = new CameraSystem(threeCam, { addEventListener: () => {}, style: {} });
    const telemetry = { flapIndex: 0, flapDegree: 0, gearState: 1, spoilers: 0 };

    updateControlState(telemetry, cam);
    assert.equal(gazeExitBtn.hidden, true);
    assert.equal(gazeExitBtn.style.left, '');
    assert.equal(gazeExitBtn.style.top, '');

    cam.setGazeTarget({ kind: 'tower', label: 'Control Tower', position: new THREE.Vector3(0, 10, 0) });
    updateControlState(telemetry, cam);
    assert.equal(gazeExitBtn.hidden, false);
    assert.equal(gazeExitBtn.style.left, '652px', 'button is placed 12px to the right of centered target');
    assert.equal(gazeExitBtn.style.top, '320px', 'button is above the centered target');

    cam.clearGaze();
    updateControlState(telemetry, cam);
    assert.equal(gazeExitBtn.hidden, true);
    assert.equal(gazeExitBtn.style.left, '');
    assert.equal(gazeExitBtn.style.top, '');
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test('computeGazeExitScreenPosition tracks projected target, flips near right edge, and clamps inside viewport', () => {
  const viewport = { left: 0, top: 0, width: 1000, height: 600 };
  const camera = createCameraLookingAt(new THREE.Vector3(0, 50, 0), new THREE.Vector3(0, 50, -100));

  // Target dead-center -> above-right of center
  const centered = computeGazeExitScreenPosition({
    cameraSystem: {
      camera,
      getGazeTargetPosition: () => new THREE.Vector3(0, 50, -100),
    },
    viewport,
    buttonWidth: 120,
    buttonHeight: 30,
  });
  assert.equal(centered.left, 512);
  assert.equal(centered.top, 258);

  // Target near right edge -> flips to the left of the target
  const rightEdge = computeGazeExitScreenPosition({
    cameraSystem: {
      camera,
      getGazeTargetPosition: () => new THREE.Vector3(85, 50, -100),
    },
    viewport,
    buttonWidth: 120,
    buttonHeight: 30,
  });
  assert.ok(rightEdge.targetX > 850, 'target projects near right edge');
  assert.ok(rightEdge.left + 120 < rightEdge.targetX, 'button flips to left side of right-edge target');
  assert.ok(rightEdge.left >= 12 && rightEdge.left + 120 <= 988, 'button stays within horizontal viewport bounds');

  // Target near top edge -> clamped below top HUD margin
  const topEdge = computeGazeExitScreenPosition({
    cameraSystem: {
      camera,
      getGazeTargetPosition: () => new THREE.Vector3(0, 120, -100),
    },
    viewport,
    buttonWidth: 120,
    buttonHeight: 30,
  });
  assert.equal(topEdge.top, 56, 'top position clamps to safe margin below HUD when target is near top');

  // Bandit gaze exposes live bandit position
  const banditPos = new THREE.Vector3(10, 50, -100);
  const cam = new CameraSystem(camera, { addEventListener: () => {}, style: {} });
  cam.combatStateProvider = () => ({ targets: [{ alive: true, position: banditPos }] });
  cam.toggleBanditGaze();
  const banditScreen = computeGazeExitScreenPosition({
    cameraSystem: cam,
    viewport,
    buttonWidth: 120,
    buttonHeight: 30,
  });
  assert.ok(banditScreen.targetX > 500, 'projects live bandit position even before first applyActiveGaze');
  assert.equal(banditScreen.left, Math.round(banditScreen.targetX + 12));
});

test('pickGazeTarget tracks moving dynamic objects and CameraSystem suppresses pinch-release taps and overrides custom views', () => {
  const camera = createCameraLookingAt(new THREE.Vector3(0, 20, 0), new THREE.Vector3(0, 20, -100));
  const rect = { left: 0, top: 0, width: 800, height: 600 };

  const shipMesh = new THREE.Mesh(new THREE.BoxGeometry(8, 4, 20), new THREE.MeshBasicMaterial());
  shipMesh.position.set(0, 20, -100);
  shipMesh.updateMatrixWorld(true);

  const shipHit = pickGazeTarget({
    clientX: 400,
    clientY: 300,
    rect,
    camera,
    sources: {
      buildings: [{ object: shipMesh, kind: 'ship', label: 'Ship', dynamic: true }],
    },
  });
  assert.equal(shipHit?.kind, 'ship');
  assert.equal(typeof shipHit?.getPosition, 'function');
  const firstPos = shipHit.getPosition().clone();
  shipMesh.position.set(50, 20, -120);
  const movedPos = shipHit.getPosition();
  assert.ok(movedPos.x - firstPos.x > 49, 'dynamic ship gaze target follows mesh movement');

  // Pinch gesture release should not trigger a tap, and customViewUpdater still honors active gaze
  const prevWin = globalThis.window;
  globalThis.window = { innerWidth: 800, innerHeight: 600, addEventListener: () => {} };
  try {
    const dom = { style: {}, addEventListener: () => {} };
    const cam = new CameraSystem(new THREE.PerspectiveCamera(), dom);
    const taps = [];
    cam.onGazeClick = (x, y) => taps.push({ x, y });

    cam.handleTouchStart({
      touches: [
        { identifier: 1, clientX: 200, clientY: 200, target: dom },
        { identifier: 2, clientX: 300, clientY: 200, target: dom },
      ],
    });
    cam.handleTouchEnd({
      type: 'touchend',
      touches: [{ identifier: 1, clientX: 200, clientY: 200, target: dom }],
    });
    cam.handleTouchEnd({ type: 'touchend', touches: [] });
    assert.equal(taps.length, 0, 'releasing a pinch does not trigger a gaze click');

    const targetPos = new THREE.Vector3(200, 30, -200);
    cam.setGazeTarget({ kind: 'ship', label: 'Ship', position: targetPos });
    cam.setCustomViewUpdater(({ camera: c }) => {
      c.position.set(0, 50, 0);
      c.lookAt(0, 0, 0);
      return true;
    });
    const aircraft = new THREE.Object3D();
    aircraft.updateMatrixWorld(true);
    cam.update(1 / 60, aircraft, { speed: 40, velocity: new THREE.Vector3(0, 0, -40) });
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.camera.quaternion);
    const toTarget = targetPos.clone().sub(cam.camera.position).normalize();
    assert.ok(forward.dot(toTarget) > 0, 'active gaze steers toward the target despite customViewUpdater lookAt');

    // Crash view also honors active gaze target
    cam.setCustomViewUpdater(null);
    cam.crashView = { target: new THREE.Vector3(0, 0, 0), radius: 20 };
    cam.update(1 / 60, aircraft, { speed: 0, velocity: new THREE.Vector3() });
    const crashForward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.camera.quaternion);
    const crashToTarget = targetPos.clone().sub(cam.camera.position).normalize();
    const crashLocal = crashToTarget.clone().applyQuaternion(cam.camera.quaternion.clone().invert());
    assert.ok(crashForward.dot(crashToTarget) > 0, 'active gaze steers toward the target in crash view');
    assert.ok(Math.abs(Math.atan2(crashLocal.x, -crashLocal.z)) <= 1.6, 'active gaze avoids a large crash-camera turn');
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test('gaze exit button has no background or backdrop tint', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../src/styles/flight-layout.css', import.meta.url), 'utf8');
  const rule = css.match(/\.btn-gaze-exit\s*\{([^}]*)\}/)?.[1];
  const sharedRule = css.match(/\.btn-reset-pov,\s*\.btn-gaze-exit,\s*\.btn-cockpit-pov\s*\{([^}]*)\}/)?.[1];
  assert.ok(rule, '.btn-gaze-exit rule must exist');
  assert.ok(sharedRule, 'shared POV button rule must exist');
  assert.match(rule, /background:\s*transparent/, 'gaze exit must not paint a button surface');
  assert.match(rule, /(^|;)\s*backdrop-filter:\s*none\s*!important\s*;/, 'gaze exit must force-reset the unprefixed backdrop filter in the minified bundle');
  assert.match(rule, /-webkit-backdrop-filter:\s*none/, 'webkit browsers must also skip the backdrop blur');
  assert.match(sharedRule, /-webkit-backdrop-filter:/, 'shared rule must set the prefixed blur retained by production CSS minification');
});
