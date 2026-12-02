import * as THREE from 'three';

const localDirection = new THREE.Vector3();
const assistedDirection = new THREE.Vector3();
const inverseBase = new THREE.Quaternion();
const viewportDirection = new THREE.Vector3();
const desiredOffset = new THREE.Quaternion();
const smoothedOffset = new THREE.Quaternion();
const viewportCorrection = new THREE.Quaternion();
const identity = new THREE.Quaternion();
const euler = new THREE.Euler(0, 0, 0, 'YXZ');
const baseQuaternion = new THREE.Quaternion();

const SCREEN_ASSIST_INSET = 0.90;
const VIEWPORT_MARGIN_PX = 12;
const FALLBACK_VIEWPORT_INSET = 0.995;
const MAX_OFFSET = THREE.MathUtils.degToRad(25);
const MAX_TURN_RATE = THREE.MathUtils.degToRad(45);
const FOLLOW_RATE = 6;
const BEHIND_FADE_START = 0.05;
const BEHIND_FADE_END = -0.05;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function viewportInset(size) {
  return size > 0 ? Math.max(0, 1 - 2 * VIEWPORT_MARGIN_PX / size) : FALLBACK_VIEWPORT_INSET;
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

function easeOffset(current, desired, dt) {
  if (!Number.isFinite(dt) || dt <= 0) return smoothedOffset.copy(desired);
  const angle = current.angleTo(desired);
  const smoothing = 1 - Math.exp(-FOLLOW_RATE * dt);
  const maxFraction = angle > 0 ? MAX_TURN_RATE * dt / angle : 1;
  return smoothedOffset.copy(current).slerp(desired, Math.min(smoothing, maxFraction));
}

function directionWithOffset(offset) {
  return assistedDirection.copy(localDirection).applyQuaternion(inverseBase.copy(offset).invert());
}

function isInsideViewport(direction, halfTanX, halfTanY) {
  const depth = -direction.z;
  return depth > 0 && Math.abs(direction.x) <= depth * halfTanX && Math.abs(direction.y) <= depth * halfTanY;
}

function keepTargetInViewport(offset, horizontalEdge, verticalEdge) {
  const direction = directionWithOffset(offset);
  if (isInsideViewport(direction, horizontalEdge, verticalEdge)) return;

  // Clamp the target ray to the viewport in the current view's coordinates.
  // A shortest-arc correction carries the current orientation through the
  // edge, without switching between yaw and pitch solutions.
  const safeDepth = Math.max(-direction.z, 1e-4);
  viewportDirection.set(
    clamp(direction.x / safeDepth, -horizontalEdge, horizontalEdge),
    clamp(direction.y / safeDepth, -verticalEdge, verticalEdge),
    -1,
  ).normalize();
  offset.multiply(viewportCorrection.setFromUnitVectors(viewportDirection, direction)).normalize();
}

export function removeGazeAssist(camera, state) {
  if (!state?.gazeAssistApplied) return;
  camera.quaternion.multiply(inverseBase.copy(state.gazeOffset).invert()).normalize();
  camera.updateMatrixWorld();
  state.gazeAssistApplied = false;
}

function applyOffset(camera, state, offset) {
  state.gazeOffset.copy(offset);
  camera.quaternion.copy(baseQuaternion).multiply(offset).normalize();
  camera.updateMatrixWorld();
  state.gazeAssistApplied = true;
}

/** Ease toward the base gaze offset, then constrain acquired targets to the viewport. */
export function applyGazeAssist(camera, state, targetPos, dt = 0, target = targetPos) {
  if (!state || !targetPos) return;
  if (!state.gazeAssistApplied) state.gazeBaseQuaternion.copy(camera.quaternion);
  baseQuaternion.copy(state.gazeBaseQuaternion);

  const halfTanY = Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV() * 0.5));
  const halfTanX = halfTanY * camera.aspect;
  const viewport = state.domElement;
  const horizontalEdge = halfTanX * viewportInset(viewport?.clientWidth);
  const verticalEdge = halfTanY * viewportInset(viewport?.clientHeight);
  const desired = screenOffset(camera, targetPos, halfTanX, halfTanY);
  euler.set(desired?.y ?? 0, desired?.x ?? 0, 0, 'YXZ');
  const offset = easeOffset(state.gazeOffset, desiredOffset.setFromEuler(euler), dt);
  if (state.gazeTrackedTarget !== target) state.gazeTrackedTarget = null;
  // Check the previous assist before easing toward the new target. A target
  // selected in the assisted view can be behind the unassisted camera.
  if (desired && state.gazeTrackedTarget !== target &&
      (localDirection.z < -1e-4 || isInsideViewport(directionWithOffset(state.gazeOffset), halfTanX, halfTanY))) {
    state.gazeTrackedTarget = target;
  }
  if (desired && state.gazeTrackedTarget === target) keepTargetInViewport(offset, horizontalEdge, verticalEdge);
  applyOffset(camera, state, offset);
}

export function applyGazeRelease(camera, state, dt = 0) {
  if (!state || state.gazeOffset.angleTo(identity) < 1e-6) return;
  baseQuaternion.copy(camera.quaternion);
  const offset = easeOffset(state.gazeOffset, identity, dt);
  if (offset.angleTo(identity) < 1e-6) {
    state.gazeOffset.identity();
    return;
  }
  applyOffset(camera, state, offset);
}
