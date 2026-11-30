import * as THREE from 'three';

const localDirection = new THREE.Vector3();
const desiredDirection = new THREE.Vector3();
const inverseCamera = new THREE.Quaternion();
const localCorrection = new THREE.Quaternion();

const SAFE_FRACTION_X = 0.4;
const SAFE_FRACTION_Y = 0.4;
const EDGE_MARGIN = 0.04;
const MIN_SAFE_ANGLE = 0.06;

export function halfFovAngles(camera) {
  const vertical = THREE.MathUtils.degToRad((camera.fov ?? 60) * 0.5);
  const aspect = camera.aspect || 16 / 9;
  return {
    x: Math.atan(Math.tan(vertical) * aspect),
    y: vertical,
  };
}

export function gazeSafeAngles(camera) {
  const fov = halfFovAngles(camera);
  return {
    x: Math.max(MIN_SAFE_ANGLE, fov.x * (SAFE_FRACTION_X - EDGE_MARGIN)),
    y: Math.max(MIN_SAFE_ANGLE, fov.y * (SAFE_FRACTION_Y - EDGE_MARGIN)),
  };
}

export function constrainDirectionToScreen(camera, targetPos) {
  localDirection.copy(targetPos).sub(camera.position);
  if (localDirection.lengthSq() < 1e-8) return;
  inverseCamera.copy(camera.quaternion).invert();
  localDirection.applyQuaternion(inverseCamera).normalize();

  const safe = gazeSafeAngles(camera);
  const yaw = Math.atan2(localDirection.x, -localDirection.z);
  const pitch = Math.atan2(localDirection.y, Math.hypot(localDirection.x, localDirection.z));
  const clampedYaw = Math.max(-safe.x, Math.min(safe.x, yaw));
  const clampedPitch = Math.max(-safe.y, Math.min(safe.y, pitch));
  if (clampedYaw === yaw && clampedPitch === pitch) return;

  desiredDirection.set(
    Math.sin(clampedYaw) * Math.cos(clampedPitch),
    Math.sin(clampedPitch),
    -Math.cos(clampedYaw) * Math.cos(clampedPitch),
  );
  localCorrection.setFromUnitVectors(localDirection, desiredDirection).invert();
  camera.quaternion.multiply(localCorrection).normalize();
  camera.updateMatrixWorld();
}
