import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CameraSystem } from '../src/cameras/CameraSystem.js';
import { updateControlState } from '../src/ui/FlightPanels.js';

test('camera back button is shared by gaze lock and dragged POV', () => {
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const back = { hidden: true };
  globalThis.document = {
    getElementById: (id) => id === 'btn-camera-back' ? back : null,
    body: { classList: { contains: () => false } },
  };
  globalThis.window = { addEventListener() {} };
  try {
    const camera = new CameraSystem(new THREE.PerspectiveCamera(), { addEventListener() {}, style: {} });
    const telemetry = { gearState: 1 };
    updateControlState(telemetry, camera);
    assert.equal(back.hidden, true);

    camera.setGazeTarget({ position: new THREE.Vector3(0, 0, -100) });
    updateControlState(telemetry, camera);
    assert.equal(back.hidden, false);

    camera.isDragging = true;
    camera.applyDragDelta(50, 20, false);
    camera.isDragging = false;
    camera.clearGaze();
    updateControlState(telemetry, camera);
    assert.equal(camera.isPovModified(), true);
    assert.equal(back.hidden, false);

    camera.setGazeTarget({ position: new THREE.Vector3(0, 0, -100) });
    camera.resetLook();
    assert.equal(camera.isGazeActive(), false);
    assert.equal(camera.isPovModified(), false);
    assert.equal(back.hidden, true);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test('CameraSystem getPovIndicatorAngle accurately computes default direction', () => {
  const cam = new CameraSystem(new THREE.PerspectiveCamera(), { addEventListener: () => {}, style: {} });
  cam.setMode(CameraSystem.MODES.COCKPIT, true);
  const defaultPitch = cam.aircraftLookPitch ?? -0.25;

  // 1. Center / default -> 0
  assert.equal(cam.getPovIndicatorAngle(), 0);

  // 2. Looking Right (yaw < 0) -> default is Left (-90 deg)
  cam.lookYaw = -0.5;
  cam.lookPitch = defaultPitch;
  assert.equal(Math.round(cam.getPovIndicatorAngle()), -90);

  // 3. Looking Left (yaw > 0) -> default is Right (+90 deg)
  cam.lookYaw = 0.5;
  cam.lookPitch = defaultPitch;
  assert.equal(Math.round(cam.getPovIndicatorAngle()), 90);

  // 4. Looking Up (pitch > defaultPitch) -> default is Down (180 deg)
  cam.lookYaw = 0;
  cam.lookPitch = defaultPitch + 0.3;
  assert.equal(Math.abs(Math.round(cam.getPovIndicatorAngle())), 180);

  // 5. Looking Down (pitch < defaultPitch) -> default is Up (0 deg)
  cam.lookYaw = 0;
  cam.lookPitch = defaultPitch - 0.3;
  assert.equal(Math.round(cam.getPovIndicatorAngle()), 0);

  // 6. Diagonal: Looking Up & Right -> default is Down & Left (-135 deg)
  cam.lookYaw = -0.3;
  cam.lookPitch = defaultPitch + 0.3;
  assert.equal(Math.round(cam.getPovIndicatorAngle()), -135);
});

test('CameraSystem applyHatLook pans camera view and returns to default when released', () => {
  const cam = new CameraSystem(new THREE.PerspectiveCamera(), { addEventListener: () => {}, style: {} });
  cam.setMode(CameraSystem.MODES.COCKPIT, true);
  cam.autoResetGaze = true; // the return path is opt-in now; these tests exercise it
  const aircraft = new THREE.Object3D();
  const defaultPitch = cam.aircraftLookPitch ?? -0.25;

  // 1. Hat Left (dirX = -1): lookYaw should increase (look left)
  cam.applyHatLook(-1, 0, 0.1);
  assert.ok(cam.lookYaw > 0, `lookYaw should be > 0, got ${cam.lookYaw}`);
  assert.equal(cam.isPovModified(), true);
  assert.equal(cam.povChangedByDrag, true);
  assert.equal(cam.isHatLooking, true);

  const yawAfterHatLeft = cam.lookYaw;

  // 2. While hat look is active, update does NOT decay POV
  cam.update(0.1, aircraft);
  assert.equal(cam.lookYaw, yawAfterHatLeft);
  assert.equal(cam.isHatLooking, false); // Resets flag for subsequent frame

  // 3. When released (no applyHatLook called), update smoothly returns to default
  cam.update(0.5, aircraft);
  assert.ok(cam.lookYaw < yawAfterHatLeft);
  assert.ok(cam.lookYaw > 0);

  // 4. Hat Up (dirY = -1): lookPitch should increase (look up)
  cam.resetPov();
  cam.applyHatLook(0, -1, 0.1);
  assert.ok(cam.lookPitch > defaultPitch, `lookPitch should be > defaultPitch, got ${cam.lookPitch}`);

  // 5. Reset immediately snaps back
  cam.resetPov();
  assert.equal(cam.lookPitch, defaultPitch);
  assert.equal(cam.isPovModified(), false);
});

test('CameraSystem applyHatLook glances to fixed target angle without spinning past and springs back quickly on release', () => {
  const cam = new CameraSystem(new THREE.PerspectiveCamera(), { addEventListener: () => {}, style: {} });
  cam.setMode(CameraSystem.MODES.COCKPIT, true);
  const aircraft = new THREE.Object3D();
  cam.autoResetGaze = true; // the return path is opt-in now; these tests exercise it
  const defaultPitch = cam.aircraftLookPitch ?? -0.25;

  // Hold Hat Left for 2 seconds (120 frames at 60Hz): must settle at hatGlanceYaw (~1.35 rad) instead of spinning indefinitely
  for (let i = 0; i < 120; i++) {
    cam.applyHatLook(-1, 0, 1 / 60);
    cam.update(1 / 60, aircraft);
  }
  assert.ok(Math.abs(cam.lookYaw - cam.hatGlanceYaw) < 0.005, `Expected lookYaw near ${cam.hatGlanceYaw}, got ${cam.lookYaw}`);
  assert.equal(cam.lookPitch, defaultPitch);
  assert.equal(cam.userLookOverridden, true);

  // Switch directly to diagonal Up-Right (dirX = +1, dirY = -1): settles at 45° diagonal target
  for (let i = 0; i < 120; i++) {
    cam.applyHatLook(1, -1, 1 / 60);
    cam.update(1 / 60, aircraft);
  }
  const expectedDiagYaw = -cam.hatGlanceYaw * Math.SQRT1_2;
  const expectedDiagPitch = defaultPitch + cam.hatGlancePitchUp * Math.SQRT1_2;
  assert.ok(Math.abs(cam.lookYaw - expectedDiagYaw) < 0.005, `Expected diagonal yaw ${expectedDiagYaw}, got ${cam.lookYaw}`);
  assert.ok(Math.abs(cam.lookPitch - expectedDiagPitch) < 0.005, `Expected diagonal pitch ${expectedDiagPitch}, got ${cam.lookPitch}`);

  // Release hat switch: returns to center within ~1.0s (60 frames at 60Hz) and clears userLookOverridden
  for (let i = 0; i < 60; i++) {
    cam.update(1 / 60, aircraft);
  }
  assert.equal(cam.isPovModified(), false);
  assert.equal(cam.lookYaw, 0);
  assert.equal(cam.lookPitch, defaultPitch);
  assert.equal(cam.povChangedByHat, false);
  assert.equal(cam.userLookOverridden, false);
});

test('CameraSystem normalizes yaw across multiple revolutions and eases along shortest arc', () => {
  const cam = new CameraSystem(new THREE.PerspectiveCamera(), { addEventListener: () => {}, style: {} });
  cam.setMode(CameraSystem.MODES.CHASE, true);
  const aircraft = new THREE.Object3D();
  cam.autoResetGaze = true; // the return path is opt-in now; these tests exercise it

  // 1. Full 360 degree orbit (2 * Math.PI) is equivalent to 0:
  cam.chaseYaw = 2 * Math.PI;
  cam.chasePitch = 0;
  assert.equal(cam.isPovModified(), false);
  assert.equal(cam.getPovIndicatorAngle(), 0);

  // 2. Dragging 360 + 0.3 rad -> returns along the 0.3 rad arc instead of a full revolution
  cam.povChangedByDrag = true;
  cam.chaseYaw = 2 * Math.PI + 0.3;
  assert.equal(cam.isPovModified(), true);
  assert.equal(Math.round(cam.getPovIndicatorAngle()), 90);

  cam.update(0.5, aircraft);
  // Should step toward 0 along shortest path, remaining in small positive range
  assert.ok(cam.chaseYaw < 0.3, `chaseYaw should be < 0.3, got ${cam.chaseYaw}`);
  assert.ok(cam.chaseYaw > 0, `chaseYaw should be > 0, got ${cam.chaseYaw}`);

  // Negative revolution: -2 * Math.PI - 0.3 rad -> returns toward 0 along positive direction
  cam.chaseYaw = -2 * Math.PI - 0.3;
  cam.povChangedByDrag = true;
  assert.equal(cam.isPovModified(), true);
  assert.equal(Math.round(cam.getPovIndicatorAngle()), -90);

  cam.update(0.5, aircraft);
  assert.ok(cam.chaseYaw > -0.3, `chaseYaw should be > -0.3, got ${cam.chaseYaw}`);
  assert.ok(cam.chaseYaw < 0, `chaseYaw should be < 0, got ${cam.chaseYaw}`);
});

test('CameraSystem updatePovReturn smoothly returns POV after drag, preserving POV during drag', () => {
  const cam = new CameraSystem(new THREE.PerspectiveCamera(), { addEventListener: () => {}, style: {} });
  cam.setMode(CameraSystem.MODES.COCKPIT, true);
  const aircraft = new THREE.Object3D();
  cam.autoResetGaze = true; // the return path is opt-in now; these tests exercise it
  const defaultPitch = cam.aircraftLookPitch ?? -0.25;

  // 1. Dragging
  cam.isDragging = true;
  cam.applyDragDelta(100, 50, false);
  const initialYaw = cam.lookYaw;
  const initialPitch = cam.lookPitch;
  assert.equal(cam.isPovModified(), true);

  // During drag: update should NOT return POV
  cam.update(0.2, aircraft);
  assert.equal(cam.lookYaw, initialYaw);
  assert.equal(cam.lookPitch, initialPitch);

  // 2. Release drag
  cam.isDragging = false;

  // After release: moves back slowly towards default
  cam.update(0.5, aircraft);
  assert.ok(Math.abs(cam.lookYaw) < Math.abs(initialYaw));
  assert.ok(Math.abs(cam.lookYaw) > 0);
  assert.ok(Math.abs(cam.lookPitch - defaultPitch) < Math.abs(initialPitch - defaultPitch));

  // Calling resetPov immediately resets to default
  cam.resetPov();
  assert.equal(cam.lookYaw, 0);
  assert.equal(cam.lookPitch, defaultPitch);
  assert.equal(cam.isPovModified(), false);
});

test('CameraSystem autoResetGaze false holds the released POV until the option is turned back on', () => {
  const cam = new CameraSystem(new THREE.PerspectiveCamera(), { addEventListener: () => {}, style: {} });
  cam.setMode(CameraSystem.MODES.COCKPIT, true);
  cam.autoResetGaze = false;
  const aircraft = new THREE.Object3D();
  const defaultPitch = cam.aircraftLookPitch ?? -0.25;

  cam.isDragging = true;
  cam.applyDragDelta(100, 50, false);
  const heldYaw = cam.lookYaw;
  const heldPitch = cam.lookPitch;
  assert.equal(cam.isPovModified(), true);
  assert.equal(cam.userLookOverridden, true);

  cam.isDragging = false;
  cam.update(0.5, aircraft);
  assert.equal(cam.lookYaw, heldYaw);
  assert.equal(cam.lookPitch, heldPitch);
  assert.equal(cam.userLookOverridden, true);

  cam.autoResetGaze = true;
  cam.update(0.5, aircraft);
  assert.ok(Math.abs(cam.lookYaw) < Math.abs(heldYaw));
  assert.ok(Math.abs(cam.lookPitch - defaultPitch) < Math.abs(heldPitch - defaultPitch));
});

test('carrier tower look follows the moving anchor and recenters without leaving it', () => {
  const camera = new THREE.PerspectiveCamera();
  const system = new CameraSystem(camera, null);
  const anchor = new THREE.Object3D();
  anchor.position.set(38, 41, 60);
  anchor.rotation.set(-0.15, -Math.PI / 2, 0, 'YXZ');
  system.setMode(CameraSystem.MODES.TOWER, true);
  system.autoResetGaze = false;
  const frame = () => system.update(1 / 60, anchor, {}, null, true);

  frame();
  assert.equal(system.getModeName(), 'CARRIER TOWER');
  assert.ok(camera.quaternion.angleTo(anchor.quaternion) < 1e-7);
  system.applyDragDelta(100, 40, false);
  frame();
  assert.ok(camera.quaternion.angleTo(anchor.quaternion) > 0.1);
  assert.deepEqual(camera.position.toArray(), anchor.position.toArray());
  assert.equal(system.isPovModified(), true);

  const relative = anchor.quaternion.clone().invert().multiply(camera.quaternion);
  anchor.position.x += 20;
  anchor.rotation.y += 0.3;
  frame();
  assert.deepEqual(camera.position.toArray(), anchor.position.toArray());
  const movedRelative = anchor.quaternion.clone().invert().multiply(camera.quaternion);
  assert.ok(relative.angleTo(movedRelative) < 1e-7);

  system.resetLook();
  frame();
  assert.ok(camera.quaternion.angleTo(anchor.quaternion) < 1e-7);
  system.applyTouchDragDelta(-80, 25);
  frame();
  assert.ok(camera.quaternion.angleTo(anchor.quaternion) > 0.1);
  system.autoResetGaze = true;
  for (let frameIndex = 0; frameIndex < 600; frameIndex++) frame();
  assert.equal(system.isPovModified(), false);
  assert.ok(camera.quaternion.angleTo(anchor.quaternion) < 1e-7);

  system.setMode(CameraSystem.MODES.CHASE, true);
  system.update(1 / 60, anchor);
  assert.equal(system.fixedSpectatorViewActive, false);
  assert.equal(system.isPovModified(), false);
  assert.ok(camera.position.distanceTo(anchor.position) > 1);
});
