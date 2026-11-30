import * as THREE from 'three';

const localDirection = new THREE.Vector3();
const inverseBase = new THREE.Quaternion();
const euler = new THREE.Euler(0, 0, 0, 'YXZ');
const baseQuaternion = new THREE.Quaternion();

const SCREEN_EDGE_START = 0.8;
const SCREEN_EDGE_END = 0.95;
const MAX_OFFSET = THREE.MathUtils.degToRad(25);
const MAX_TURN_RATE = THREE.MathUtils.degToRad(45);
const FOLLOW_RATE = 6;
const BEHIND_FADE_START = 0.05;
const BEHIND_FADE_END = -0.05;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function ramp(value, start, end) {
  if (end === start) return value >= end ? 1 : 0;
  return clamp((value - start) / (end - start), 0, 1);
}

function behindFade(forward) {
  if (forward >= BEHIND_FADE_START) return 1;
  if (forward <= BEHIND_FADE_END) return 0;
  return (forward - BEHIND_FADE_END) / (BEHIND_FADE_START - BEHIND_FADE_END);
}

function screenOffset(camera, targetPos) {
  const halfTanY = Math.tan(THREE.MathUtils.degToRad(camera.fov ?? 60) * 0.5);
  const halfTanX = halfTanY * (camera.aspect || 16 / 9);
  localDirection.copy(targetPos).sub(camera.position);
  if (localDirection.lengthSq() < 1e-8) return null;
  localDirection.applyQuaternion(inverseBase.copy(baseQuaternion).invert()).normalize();
  const forward = -localDirection.z;
  const fade = behindFade(forward);
  if (fade <= 0) return { x: 0, y: 0, fade };
  if (forward < 1e-4) return { x: 0, y: 0, fade: 0 };

  const screenX = localDirection.x / (forward * halfTanX);
  const screenY = localDirection.y / (forward * halfTanY);
  const x = -Math.sign(screenX) * ramp(Math.abs(screenX), SCREEN_EDGE_START, SCREEN_EDGE_END) * Math.atan(Math.abs(screenX) * halfTanX);
  const y = Math.sign(screenY) * ramp(Math.abs(screenY), SCREEN_EDGE_START, SCREEN_EDGE_END) * Math.atan(Math.abs(screenY) * halfTanY);
  const magnitude = Math.hypot(x, y);
  const scale = magnitude > MAX_OFFSET ? MAX_OFFSET / magnitude : 1;
  return { x: x * scale * fade, y: y * scale * fade, fade };
}

function limitOffset(state, targetYaw, targetPitch, dt) {
  if (!Number.isFinite(dt) || dt <= 0) {
    return { yaw: clamp(targetYaw, -MAX_OFFSET, MAX_OFFSET), pitch: clamp(targetPitch, -MAX_OFFSET, MAX_OFFSET) };
  }
  const currentYaw = state.gazeYaw || 0;
  const currentPitch = state.gazePitch || 0;
  const smoothFactor = 1 - Math.exp(-FOLLOW_RATE * dt);
  const smoothYaw = currentYaw + (targetYaw - currentYaw) * smoothFactor;
  const smoothPitch = currentPitch + (targetPitch - currentPitch) * smoothFactor;
  const deltaYaw = smoothYaw - currentYaw;
  const deltaPitch = smoothPitch - currentPitch;
  const deltaMagnitude = Math.hypot(deltaYaw, deltaPitch);
  const maxStep = MAX_TURN_RATE * dt;
  const stepScale = deltaMagnitude > maxStep ? maxStep / deltaMagnitude : 1;
  const yaw = currentYaw + deltaYaw * stepScale;
  const pitch = currentPitch + deltaPitch * stepScale;
  const magnitude = Math.hypot(yaw, pitch);
  const magnitudeScale = magnitude > MAX_OFFSET ? MAX_OFFSET / magnitude : 1;
  return { yaw: yaw * magnitudeScale, pitch: pitch * magnitudeScale };
}

export function removeGazeAssist(camera, state) {
  if (!state?.gazeAssistApplied) return;
  euler.set(state.gazeAppliedPitch || 0, state.gazeAppliedYaw || 0, 0, 'YXZ');
  camera.quaternion.multiply(new THREE.Quaternion().setFromEuler(euler).invert()).normalize();
  camera.updateMatrixWorld();
  state.gazeAssistApplied = false;
}

/** Add a bounded, smoothed yaw/pitch offset relative to the current base pose. */
export function applyGazeAssist(camera, state, targetPos, dt = 0) {
  if (!state || !targetPos) return;
  if (!state.gazeAssistApplied) {
    baseQuaternion.copy(camera.quaternion);
    state.gazeBaseQuaternion = state.gazeBaseQuaternion || new THREE.Quaternion();
    state.gazeBaseQuaternion.copy(baseQuaternion);
  } else {
    baseQuaternion.copy(state.gazeBaseQuaternion);
  }

  const desired = screenOffset(camera, targetPos) || { x: 0, y: 0, fade: 0 };
  const offset = limitOffset(state, desired.x, desired.y, dt);
  state.gazeYaw = offset.yaw;
  state.gazePitch = offset.pitch;

  euler.set(state.gazePitch, state.gazeYaw, 0, 'YXZ');
  camera.quaternion.copy(baseQuaternion).multiply(new THREE.Quaternion().setFromEuler(euler)).normalize();
  camera.updateMatrixWorld();
  state.gazeAssistApplied = true;
  state.gazeAppliedYaw = state.gazeYaw;
  state.gazeAppliedPitch = state.gazePitch;
}

export function applyGazeRelease(camera, state, dt = 0) {
  if (!state) return;
  if (Math.abs(state.gazeYaw || 0) < 1e-6 && Math.abs(state.gazePitch || 0) < 1e-6) return;
  baseQuaternion.copy(camera.quaternion);
  const offset = limitOffset(state, 0, 0, dt);
  state.gazeYaw = offset.yaw;
  state.gazePitch = offset.pitch;
  if (Math.abs(state.gazeYaw) < 1e-6 && Math.abs(state.gazePitch) < 1e-6) {
    camera.quaternion.copy(baseQuaternion);
    state.gazeYaw = 0;
    state.gazePitch = 0;
    state.gazeAppliedYaw = 0;
    state.gazeAppliedPitch = 0;
    state.gazeAssistApplied = false;
  } else {
    euler.set(state.gazePitch, state.gazeYaw, 0, 'YXZ');
    camera.quaternion.copy(baseQuaternion).multiply(new THREE.Quaternion().setFromEuler(euler)).normalize();
    state.gazeAppliedYaw = state.gazeYaw;
    state.gazeAppliedPitch = state.gazePitch;
    state.gazeAssistApplied = true;
  }
  camera.updateMatrixWorld();
}
