import * as THREE from 'three';

const localDirection = new THREE.Vector3();
const assistedDirection = new THREE.Vector3();
const inverseBase = new THREE.Quaternion();
const euler = new THREE.Euler(0, 0, 0, 'YXZ');
const baseQuaternion = new THREE.Quaternion();

const SCREEN_ASSIST_INSET = 0.90;
const VIEWPORT_INSET = 0.995;
const MAX_OFFSET = THREE.MathUtils.degToRad(25);
const MAX_TURN_RATE = THREE.MathUtils.degToRad(45);
const FOLLOW_RATE = 6;
const BEHIND_FADE_START = 0.05;
const BEHIND_FADE_END = -0.05;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function behindFade(forward) {
  if (forward >= BEHIND_FADE_START) return 1;
  if (forward <= BEHIND_FADE_END) return 0;
  return (forward - BEHIND_FADE_END) / (BEHIND_FADE_START - BEHIND_FADE_END);
}

function screenOffset(camera, targetPos, halfTanX, halfTanY) {
  localDirection.copy(targetPos).sub(camera.position);
  if (localDirection.lengthSq() < 1e-8) return null;
  localDirection.applyQuaternion(inverseBase.copy(baseQuaternion).invert()).normalize();
  const forward = -localDirection.z;
  const fade = behindFade(forward);
  if (fade <= 0) return { x: 0, y: 0, fade };
  if (forward < 1e-4) return { x: 0, y: 0, fade: 0 };

  const screenX = localDirection.x / (forward * halfTanX);
  const screenY = localDirection.y / (forward * halfTanY);
  const insetX = Math.atan(SCREEN_ASSIST_INSET * halfTanX);
  const insetY = Math.atan(SCREEN_ASSIST_INSET * halfTanY);
  const yawCorrection = Math.max(0, Math.atan(Math.abs(screenX) * halfTanX) - insetX);
  const pitchCorrection = Math.max(0, Math.atan(Math.abs(screenY) * halfTanY) - insetY);
  const x = -Math.sign(screenX) * yawCorrection;
  const y = Math.sign(screenY) * pitchCorrection;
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
  return {
    yaw: currentYaw + deltaYaw * stepScale,
    pitch: currentPitch + deltaPitch * stepScale,
  };
}

function keepTargetInViewport(offset, halfTanX, halfTanY) {
  const targetYaw = -Math.atan2(localDirection.x, -localDirection.z);
  // Use the equivalent angle closest to the current view across the rear seam.
  const yawDelta = targetYaw - offset.yaw;
  const yawToTarget = offset.yaw + Math.atan2(Math.sin(yawDelta), Math.cos(yawDelta));
  const horizontalEdge = halfTanX * VIEWPORT_INSET;
  const yawLimit = Math.atan(horizontalEdge);
  const yaw = clamp(offset.yaw, yawToTarget - yawLimit, yawToTarget + yawLimit);
  const relativeYaw = yaw - yawToTarget;
  const horizontalLength = Math.hypot(localDirection.x, localDirection.z);
  const x = horizontalLength * Math.sin(relativeYaw);
  const depth = horizontalLength * Math.cos(relativeYaw);
  const pitchToTarget = Math.atan2(localDirection.y, depth);

  // Pitch changes both projected axes. Keep enough forward depth for x
  // to stay inside the horizontal edge while also constraining y.
  const minDepth = Math.abs(x) / horizontalEdge;
  const pitchLimitX = Math.acos(clamp(minDepth / Math.hypot(depth, localDirection.y), 0, 1));
  const pitchLimit = Math.min(pitchLimitX, Math.atan(halfTanY * VIEWPORT_INSET));
  return {
    yaw,
    pitch: clamp(offset.pitch, pitchToTarget - pitchLimit, pitchToTarget + pitchLimit),
  };
}

export function removeGazeAssist(camera, state) {
  if (!state?.gazeAssistApplied) return;
  euler.set(state.gazeAppliedPitch || 0, state.gazeAppliedYaw || 0, 0, 'YXZ');
  camera.quaternion.multiply(new THREE.Quaternion().setFromEuler(euler).invert()).normalize();
  camera.updateMatrixWorld();
  state.gazeAssistApplied = false;
}

/** Add a bounded, smoothed yaw/pitch offset relative to the current base pose. */
export function applyGazeAssist(camera, state, targetPos, dt = 0, target = targetPos) {
  if (!state || !targetPos) return;
  if (!state.gazeAssistApplied) {
    baseQuaternion.copy(camera.quaternion);
    state.gazeBaseQuaternion = state.gazeBaseQuaternion || new THREE.Quaternion();
    state.gazeBaseQuaternion.copy(baseQuaternion);
  } else {
    baseQuaternion.copy(state.gazeBaseQuaternion);
  }

  const halfTanY = Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV() * 0.5));
  const halfTanX = halfTanY * camera.aspect;
  const desired = screenOffset(camera, targetPos, halfTanX, halfTanY);
  let offset = limitOffset(state, desired?.x ?? 0, desired?.y ?? 0, dt);
  // Acquire forward targets and keep tracking that same target through turns.
  if (state.gazeTrackedTarget !== target) state.gazeTrackedTarget = null;
  if (desired && localDirection.z < -1e-4) state.gazeTrackedTarget = target;
  if (desired && state.gazeTrackedTarget === target) {
    euler.set(offset.pitch, offset.yaw, 0, 'YXZ');
    const direction = assistedDirection.copy(localDirection).applyQuaternion(inverseBase.setFromEuler(euler).invert());
    if (-direction.z * halfTanX < Math.abs(direction.x) || -direction.z * halfTanY < Math.abs(direction.y)) {
      offset = keepTargetInViewport(offset, halfTanX, halfTanY);
    }
  }
  state.gazeYaw = Math.atan2(Math.sin(offset.yaw), Math.cos(offset.yaw));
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
