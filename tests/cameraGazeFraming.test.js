import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CameraSystem } from '../src/cameras/CameraSystem.js';

const MAX_OFFSET = THREE.MathUtils.degToRad(25);
const identity = new THREE.Quaternion();
const MAX_STEP = THREE.MathUtils.degToRad(45) / 60;

function cameraLookingForward(position = new THREE.Vector3()) {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 10000);
  camera.position.copy(position);
  camera.lookAt(position.x, position.y, position.z - 100);
  camera.updateMatrixWorld(true);
  return camera;
}

function targetAtYaw(origin, yaw, distance = 500) {
  return origin.clone().add(new THREE.Vector3(Math.sin(yaw), 0, -Math.cos(yaw)).multiplyScalar(distance));
}

function targetAtPitch(origin, pitch, distance = 500) {
  return origin.clone().add(new THREE.Vector3(0, Math.sin(pitch), -Math.cos(pitch)).multiplyScalar(distance));
}

function targetAtCorner(origin, normalizedX, normalizedY, distance = 500) {
  const halfTanY = Math.tan(THREE.MathUtils.degToRad(30));
  const halfTanX = halfTanY * (16 / 9);
  return origin.clone().add(new THREE.Vector3(
    normalizedX * halfTanX,
    normalizedY * halfTanY,
    -1,
  ).normalize().multiplyScalar(distance));
}

function update(system, camera, count = 1, dt = 1 / 60) {
  const aircraft = new THREE.Object3D();
  aircraft.updateMatrixWorld(true);
  for (let index = 0; index < count; index++) system.update(dt, aircraft, {});
}

test('gaze leaves a target near the center untouched', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  const aircraft = new THREE.Object3D();
  aircraft.updateMatrixWorld(true);
  system.setCustomViewUpdater(() => false);
  for (let frame = 0; frame < 60; frame++) system.update(1 / 60, aircraft, {});
  const targetPos = targetAtYaw(camera.position, 0.05);
  system.setGazeTarget({ position: targetPos });
  const before = camera.quaternion.clone();

  update(system, camera, 60);

  assert.ok(camera.quaternion.angleTo(before) < 1e-4, 'near-center target leaves the base view unchanged');
  assert.equal(system.gazeOffset.angleTo(identity), 0);
});

test('gaze starts assisting near the screen edge and ramps smoothly', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  system.setCustomViewUpdater(() => true);
  const halfTanX = Math.tan(THREE.MathUtils.degToRad(30)) * camera.aspect;
  const targetPos = camera.position.clone().add(new THREE.Vector3(halfTanX * 0.96, 0, -1).multiplyScalar(500));
  system.setGazeTarget({ position: targetPos });

  update(system, camera);
  const firstStep = system.gazeOffset.angleTo(identity);
  assert.ok(firstStep > 0 && firstStep <= MAX_STEP + 1e-9, 'first assist step is smooth and rate-limited');

  update(system, camera, 59);
  assert.ok(system.gazeOffset.angleTo(identity) <= MAX_OFFSET + 1e-6, 'assist stays within the offset cap');
  assert.ok(system.gazeOffset.angleTo(identity) > firstStep, 'assist ramps up after the first frame');
});

test('a rear target respects both gaze caps', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  system.setGazeTarget({ position: targetAtYaw(camera.position, Math.PI * 0.9) });

  const previous = new THREE.Quaternion();
  for (let frame = 0; frame < 90; frame++) {
    update(system, camera);
    assert.ok(system.gazeOffset.angleTo(identity) <= MAX_OFFSET + 1e-6, 'total offset stays capped');
    assert.ok(system.gazeOffset.angleTo(previous) <= MAX_STEP + 1e-9, 'per-frame step stays rate-limited');
    previous.copy(system.gazeOffset);
  }
});

test('a target behind the camera releases the assist instead of flipping', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  system.setGazeTarget({ position: targetAtYaw(camera.position, Math.PI * 0.9) });
  update(system, camera, 20);
  const beforeBehind = system.gazeOffset.angleTo(identity);

  system.setGazeTarget({ position: targetAtYaw(camera.position, Math.PI) });
  update(system, camera, 20);
  assert.ok(system.gazeOffset.angleTo(identity) <= beforeBehind + MAX_STEP, 'behind-camera target does not cause a large turn');
});

test('clearing gaze eases the offset back to the base view', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  system.setCustomViewUpdater(() => false);
  system.setGazeTarget({ position: targetAtYaw(camera.position, 0.9) });
  update(system, camera, 20);
  const offset = system.gazeOffset.angleTo(identity);
  assert.ok(offset > 0);

  system.clearGaze();
  const aircraft = new THREE.Object3D();
  aircraft.updateMatrixWorld(true);
  for (let frame = 0; frame < 60; frame++) {
    const before = camera.quaternion.clone();
    system.update(1 / 60, aircraft, {});
    if (frame > 0) {
      const step = camera.quaternion.angleTo(before);
      assert.ok(step <= MAX_STEP + 1e-9 || step < 0.05, 'release is rate-limited');
    }
  }
  assert.ok(system.gazeOffset.angleTo(identity) < offset, 'offset starts easing back');
});

test('bandit gaze follows the bounded assist rules', () => {
  const camera = cameraLookingForward(new THREE.Vector3(0, 1000, 0));
  const system = new CameraSystem(camera, null);
  const bandit = { alive: true, position: targetAtYaw(camera.position, -0.05, 300) };
  system.setCombatStateProvider(() => ({ targets: [bandit] }));
  const aircraft = new THREE.Object3D();
  aircraft.position.copy(camera.position);
  aircraft.updateMatrixWorld(true);
  system.setCustomViewUpdater(({ camera: view }) => {
    view.position.copy(aircraft.position);
    view.lookAt(view.position.x, view.position.y, view.position.z - 100);
    return true;
  });

  system.toggleBanditGaze();
  update(system, camera, 20);
  assert.ok(system.gazeOffset.angleTo(identity) <= MAX_OFFSET + 1e-6, 'nearby bandit does not force a large turn');

  bandit.position.copy(targetAtYaw(camera.position, 0.9, 300));
  update(system, camera, 20);
  assert.ok(system.gazeOffset.angleTo(identity) <= MAX_OFFSET + 1e-6, 'edge bandit stays within the offset cap');
});

test('gaze response settles similarly at 30, 60 and 120 FPS', () => {
  const offsets = [];
  for (const fps of [30, 60, 120]) {
    const camera = cameraLookingForward();
    const system = new CameraSystem(camera, null);
    system.setCustomViewUpdater(() => false);
    system.setGazeTarget({ position: targetAtYaw(camera.position, 0.9) });
    update(system, camera, fps, 1 / fps);
    offsets.push(system.gazeOffset.angleTo(identity));
  }
  assert.ok(Math.max(...offsets) - Math.min(...offsets) < THREE.MathUtils.degToRad(1), 'one-second offset is frame-rate independent');
});

test('diagonal gaze inside the viewport respects the soft assist caps', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  system.setCustomViewUpdater(() => true);
  system.setGazeTarget({ position: targetAtCorner(camera.position, 0.98, 0.98) });

  let previousMagnitude = 0;
  for (let frame = 0; frame < 90; frame++) {
    update(system, camera);
    const magnitude = system.gazeOffset.angleTo(identity);
    assert.ok(magnitude <= MAX_OFFSET + 1e-6, 'combined yaw/pitch stays within 25 degrees');
    assert.ok(magnitude - previousMagnitude <= MAX_STEP + 1e-9, 'combined turn step stays within 0.75 degrees at 60 FPS');
    previousMagnitude = magnitude;
  }
});

test('toggling bandit gaze off eases the assist back instead of clearing it', () => {
  const camera = cameraLookingForward(new THREE.Vector3(0, 1000, 0));
  const system = new CameraSystem(camera, null);
  const bandit = { alive: true, position: targetAtYaw(camera.position, 0.9, 300) };
  system.setCombatStateProvider(() => ({ targets: [bandit] }));
  system.setMode(CameraSystem.MODES.CHASE, true);
  system.setCustomViewUpdater(() => false);
  const aircraft = new THREE.Object3D();
  aircraft.position.copy(camera.position);
  aircraft.updateMatrixWorld(true);
  system.toggleBanditGaze();
  for (let frame = 0; frame < 20; frame++) system.update(1 / 60, aircraft, {});
  const before = system.gazeOffset.angleTo(identity);
  assert.ok(before > 0);

  system.toggleBanditGaze();
  assert.ok(system.gazeOffset.angleTo(identity) > 0, 'toggle preserves the assist state for release');
  system.update(1 / 60, aircraft, {});
  const after = system.gazeOffset.angleTo(identity);
  assert.ok(after < before, 'assist starts easing back after H-key release');
});

test('the viewport constraint keeps an opposite-side jump visible at a corner', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  system.setCustomViewUpdater(() => true);
  system.setGazeTarget({ position: targetAtCorner(camera.position, 2, 2) });
  update(system, camera, 90);

  const target = targetAtCorner(camera.position, -2, -2);
  system.setGazeTarget({ position: target });
  update(system, camera);
  const projected = target.clone().project(camera);
  assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1);
});

test('gaze keeps the target at least 12 CSS pixels from each edge after a viewport resize', () => {
  const camera = cameraLookingForward();
  const canvas = { clientWidth: 1440, clientHeight: 810, addEventListener() {}, style: {} };
  const system = new CameraSystem(camera, canvas);
  system.setCustomViewUpdater(() => true);

  for (const [width, height] of [[1440, 810], [390, 660], [568, 320]]) {
    canvas.clientWidth = width;
    canvas.clientHeight = height;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();

    for (const side of [-1, 1]) {
      const target = targetAtCorner(camera.position, side * 2, side * 2);
      system.setGazeTarget({ position: target });
      update(system, camera);
      const projected = target.clone().project(camera);
      const horizontalMargin = (1 - Math.abs(projected.x)) * width / 2;
      const verticalMargin = (1 - Math.abs(projected.y)) * height / 2;

      assert.ok(horizontalMargin >= 12 - 1e-6, `horizontal margin: ${horizontalMargin}px`);
      assert.ok(verticalMargin >= 12 - 1e-6, `vertical margin: ${verticalMargin}px`);
    }
  }
});

test('gaze release rate cap applies from a settled diagonal offset', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  system.setCustomViewUpdater(() => false);
  system.setGazeTarget({ position: targetAtCorner(camera.position, 2, 2) });
  update(system, camera, 90);
  const before = system.gazeOffset.angleTo(identity);
  assert.ok(before > MAX_STEP);

  system.clearGaze();
  update(system, camera);
  const after = system.gazeOffset.angleTo(identity);
  assert.ok(before - after <= MAX_STEP + 1e-9, 'release respects the combined 45 deg/s rate cap');
});

test('gaze keeps a moving target inside the viewport while avoiding centering', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  const aircraft = new THREE.Object3D();
  aircraft.updateMatrixWorld(true);
  system.setMode(CameraSystem.MODES.CHASE, true);
  const targetPos = new THREE.Vector3(0, 1.5, -500);
  system.setGazeTarget({ position: targetPos });

  for (let frame = 0; frame < 30; frame++) system.update(1 / 60, aircraft, {});
  targetPos.set(800, 1.5, -500);
  for (let frame = 0; frame < 120; frame++) system.update(1 / 60, aircraft, {});

  const local = targetPos.clone().sub(camera.position).applyQuaternion(camera.quaternion.clone().invert()).normalize();
  const halfTanY = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
  const screenX = local.x / (-local.z * halfTanY * camera.aspect);
  const screenY = local.y / (-local.z * halfTanY);
  assert.ok(Math.abs(screenX) < 1, 'target remains horizontally inside the viewport');
  assert.ok(Math.abs(screenY) < 1, 'target remains vertically inside the viewport');
});

test('gaze settles a target near the inset edge instead of centering it', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  system.setCustomViewUpdater(() => false);
  const targetYaw = THREE.MathUtils.degToRad(50);
  system.setGazeTarget({ position: targetAtYaw(camera.position, targetYaw) });
  update(system, camera, 120);

  const local = system.getGazeTargetPosition().clone().sub(camera.position).applyQuaternion(camera.quaternion.clone().invert()).normalize();
  const halfTanX = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * camera.aspect;
  const screenX = local.x / (-local.z * halfTanX);
  assert.ok(screenX > 0.8 && screenX < 1, 'target settles near the inset edge, not the center');
});

test('gaze keeps a moving target visible on every frame past the soft offset cap', () => {
  for (const fps of [30, 60, 120]) {
    const camera = cameraLookingForward();
    const system = new CameraSystem(camera, null);
    system.setCustomViewUpdater(() => true);
    const target = new THREE.Vector3();
    system.setGazeTarget({ position: target });

    for (let frame = 0; frame <= fps * 2; frame++) {
      const degrees = Math.min(80, 35 + 30 * frame / fps);
      target.copy(targetAtYaw(camera.position, THREE.MathUtils.degToRad(degrees)));
      update(system, camera, 1, 1 / fps);
      const projected = target.clone().project(camera);
      assert.ok(projected.x > 0 && projected.x < 1, `target stays visible at ${degrees}° and ${fps} FPS`);
    }
    assert.ok(system.gazeOffset.angleTo(identity) > MAX_OFFSET, 'visibility takes priority over the soft offset cap');

    system.clearGaze();
    const before = system.gazeOffset.angleTo(identity);
    update(system, camera, 1, 1 / fps);
    const releaseStep = before - system.gazeOffset.angleTo(identity);
    assert.ok(releaseStep > 0 && releaseStep <= MAX_STEP * 60 / fps + 1e-9);
  }
});

test('a selected target stays visible through a full turn of the default camera', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  const target = targetAtYaw(camera.position, 0);
  let heading = 0;
  system.setCustomViewUpdater(({ camera: view }) => {
    view.rotation.set(0, heading, 0);
    return true;
  });
  system.setGazeTarget({ position: target });

  for (let degrees = 0; degrees <= 360; degrees++) {
    heading = THREE.MathUtils.degToRad(degrees);
    const previous = camera.quaternion.clone();
    update(system, camera);
    const projected = target.clone().project(camera);
    assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1 && Math.abs(projected.z) < 1,
      `target remains in the viewport at ${degrees}°`);
    assert.ok(camera.quaternion.angleTo(previous) < THREE.MathUtils.degToRad(2),
      `camera does not snap at ${degrees}°`);
  }
});

test('an acquired gaze target stays visible without a snap through a vertical loop', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  const target = new THREE.Vector3();
  system.setCustomViewUpdater(() => true);
  system.setGazeTarget({ position: target });

  for (let degrees = 0; degrees <= 360; degrees++) {
    target.copy(targetAtPitch(camera.position, THREE.MathUtils.degToRad(degrees)));
    const previous = camera.quaternion.clone();
    update(system, camera);
    const projected = target.clone().project(camera);
    assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1 && Math.abs(projected.z) < 1,
      `target remains visible at ${degrees}°`);
    assert.ok(camera.quaternion.angleTo(previous) < THREE.MathUtils.degToRad(2),
      `camera does not snap at ${degrees}°`);
  }
});

test('an acquired gaze target stays visible without a snap through a diagonal loop', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  const target = new THREE.Vector3();
  system.setCustomViewUpdater(() => true);
  system.setGazeTarget({ position: target });

  for (let degrees = 0; degrees <= 360; degrees++) {
    const angle = THREE.MathUtils.degToRad(degrees);
    const diagonal = Math.sin(angle) / Math.SQRT2;
    target.set(diagonal, diagonal, -Math.cos(angle)).multiplyScalar(500);
    const previous = camera.quaternion.clone();
    update(system, camera);
    const projected = target.clone().project(camera);
    assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1 && Math.abs(projected.z) < 1,
      `target remains visible at ${degrees}°`);
    const step = THREE.MathUtils.radToDeg(camera.quaternion.angleTo(previous));
    assert.ok(step < 3, `camera moves ${step}° at ${degrees}°`);
  }
});

test('gaze acquires a newly selected target visible in the assisted rear view', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  const target = new THREE.Vector3();
  system.setCustomViewUpdater(() => true);
  system.setGazeTarget({ position: target });

  for (let degrees = 0; degrees <= 150; degrees++) {
    target.copy(targetAtYaw(camera.position, THREE.MathUtils.degToRad(degrees)));
    update(system, camera);
  }
  const nearbyTarget = targetAtYaw(camera.position, THREE.MathUtils.degToRad(149.9));
  for (const position of [target, nearbyTarget]) {
    assert.ok(position.clone().project(camera).x < 1, 'target is visible when selected');
    system.setGazeTarget({ position });
    for (let frame = 0; frame < 30; frame++) {
      update(system, camera);
      const projected = position.clone().project(camera);
      assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1 && Math.abs(projected.z) < 1,
        'the newly selected target stays visible');
    }
  }
});

test('fixed spectator gaze acquires, follows, and releases a moving target', () => {
  const camera = cameraLookingForward();
  const system = new CameraSystem(camera, null);
  const anchor = new THREE.Object3D();
  const position = new THREE.Vector3(0, 0, -500);
  let alive = true;
  system.setGazeTarget({ getPosition: () => alive ? position : null });
  system.update(1 / 60, anchor, {}, null, true);
  assert.equal(system.gazePositionValid, true);

  for (let frame = 1; frame <= 120; frame++) {
    position.copy(targetAtYaw(anchor.position, frame / 120 * 1.2));
    system.update(1 / 60, anchor, {}, null, true);
    const projected = position.clone().project(camera);
    assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1,
      'the selected aircraft stays visible from the fixed viewpoint');
    assert.deepEqual(camera.position, anchor.position);
  }

  alive = false;
  system.update(1 / 60, anchor, {}, null, true);
  assert.equal(system.isGazeActive(), false);
  for (let frame = 0; frame < 180; frame++) system.update(1 / 60, anchor, {}, null, true);
  assert.ok(camera.quaternion.angleTo(anchor.quaternion) < 1e-4, 'release restores the fixed view');
});
