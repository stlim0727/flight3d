import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CameraSystem } from '../src/cameras/CameraSystem.js';
import { gazeSafeAngles, halfFovAngles } from '../src/cameras/cameraGazeFraming.js';

function cameraLookingForward(position = new THREE.Vector3()) {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 10000);
  camera.position.copy(position);
  camera.lookAt(position.x, position.y, position.z - 100);
  camera.updateMatrixWorld(true);
  return camera;
}

function targetAtAngles(origin, yaw, pitch, distance = 500) {
  const direction = new THREE.Vector3(
    Math.sin(yaw),
    Math.sin(pitch),
    -Math.cos(yaw) * Math.cos(pitch),
  ).normalize();
  return origin.clone().addScaledVector(direction, distance);
}

function localAngles(camera, targetPos) {
  const local = targetPos.clone().sub(camera.position).applyQuaternion(camera.quaternion.clone().invert()).normalize();
  return {
    yaw: Math.atan2(local.x, -local.z),
    pitch: Math.atan2(local.y, Math.hypot(local.x, -local.z)),
  };
}

function systemWithTarget(camera, targetPos) {
  const system = new CameraSystem(camera, null);
  system.setGazeTarget({ kind: 'tower', label: 'Tower', position: targetPos });
  return system;
}

function defaultCameraUpdate(system, camera) {
  const aircraft = new THREE.Object3D();
  aircraft.updateMatrixWorld(true);
  system.setCustomViewUpdater(() => {
    camera.lookAt(camera.position.x, camera.position.y, camera.position.z - 100);
    return true;
  });
  system.update(1 / 60, aircraft, {});
}

test('gaze leaves a target near the center untouched while the default view evolves', () => {
  const camera = cameraLookingForward();
  const system = systemWithTarget(camera, targetAtAngles(camera.position, 0.05, -0.03));
  const before = localAngles(camera, system.getGazeTargetPosition());

  defaultCameraUpdate(system, camera);
  const after = localAngles(camera, system.getGazeTargetPosition());
  assert.ok(Math.abs(after.yaw - before.yaw) < 1e-6, 'near-center target does not change horizontal framing');
  assert.ok(Math.abs(after.pitch - before.pitch) < 1e-6, 'near-center target does not change vertical framing');
});

test('gaze applies only the excess angle when a target crosses the horizontal dead zone', () => {
  const camera = cameraLookingForward();
  const { x: safeX } = gazeSafeAngles(camera);
  const targetPos = targetAtAngles(camera.position, safeX + 0.15, 0);
  const system = systemWithTarget(camera, targetPos);

  defaultCameraUpdate(system, camera);
  const after = localAngles(camera, targetPos);
  assert.ok(after.yaw > safeX * 0.9 && after.yaw < safeX + 1e-3, 'target rests near the safe boundary');
  assert.ok(after.yaw < 0.15 + safeX, 'camera moves by the excess angle, not all the way to center');
});

test('gaze keeps an off-screen target within view and does not recenter when it returns', () => {
  const camera = cameraLookingForward();
  const { x: safeX } = gazeSafeAngles(camera);
  const { x: halfFovX } = halfFovAngles(camera);
  const targetPos = targetAtAngles(camera.position, halfFovX * 1.4, 0);
  const system = systemWithTarget(camera, targetPos);

  defaultCameraUpdate(system, camera);
  const offScreen = localAngles(camera, targetPos);
  assert.ok(Math.abs(offScreen.yaw) <= safeX + 1e-3, 'off-screen target returns to the safe boundary');

  targetPos.copy(targetAtAngles(camera.position, safeX * 0.5, 0));
  defaultCameraUpdate(system, camera);
  const centerQuaternion = camera.quaternion.clone();
  camera.lookAt(camera.position.x, camera.position.y, camera.position.z - 100);
  const defaultAngle = camera.quaternion.angleTo(centerQuaternion);
  assert.ok(defaultAngle < 1e-6, 'target back inside the dead zone leaves the default view untouched');
});

test('gaze clamps vertical drift to the safe boundary without centering it', () => {
  const camera = cameraLookingForward();
  const { y: safeY } = gazeSafeAngles(camera);
  const targetPos = targetAtAngles(camera.position, 0, safeY * 0.5);
  const system = systemWithTarget(camera, targetPos);

  defaultCameraUpdate(system, camera);
  const inside = localAngles(camera, targetPos);
  assert.ok(Math.abs(inside.pitch - safeY * 0.5) < 1e-6, 'near-center vertical drift leaves the view unchanged');

  targetPos.copy(targetAtAngles(camera.position, 0, -safeY * 1.5));
  defaultCameraUpdate(system, camera);
  const clamped = localAngles(camera, targetPos);
  assert.ok(Math.abs(clamped.pitch) <= safeY + 1e-3, 'off-screen vertical target returns to the safe boundary');
});

test('bandit gaze preserves the default view until the nearest bandit reaches the edge', () => {
  const camera = cameraLookingForward(new THREE.Vector3(0, 1000, 0));
  const system = new CameraSystem(camera, null);
  const bandit = { alive: true, position: targetAtAngles(camera.position, -0.05, 0.02, 300) };
  system.setCombatStateProvider(() => ({ targets: [bandit] }));
  system.setMode(CameraSystem.MODES.CHASE, true);
  const aircraft = new THREE.Object3D();
  aircraft.position.copy(camera.position);
  aircraft.updateMatrixWorld(true);
  system.setCustomViewUpdater(({ camera: view }) => {
    view.position.copy(aircraft.position);
    view.lookAt(view.position.x, view.position.y, view.position.z - 100);
    return true;
  });

  system.toggleBanditGaze();
  system.update(1 / 60, aircraft, {});
  const nearCenter = localAngles(camera, bandit.position);
  assert.ok(Math.abs(nearCenter.yaw) < 0.1, 'nearby bandit stays off-center in chase view');

  const { x: halfFovX } = halfFovAngles(camera);
  bandit.position.copy(targetAtAngles(camera.position, halfFovX * 1.2, 0, 300));
  system.update(1 / 60, aircraft, {});
  const nearEdge = localAngles(camera, bandit.position);
  const defaultDirection = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const banditDirection = bandit.position.clone().sub(camera.position).normalize();
  assert.ok(defaultDirection.dot(banditDirection) > 0.6, 'distant bandit is pulled back toward the viewport');
});
