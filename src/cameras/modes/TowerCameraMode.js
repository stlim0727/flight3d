import * as THREE from 'three';

/**
 * TowerCameraMode — airport control tower vantage point looking at aircraft.
 */
export class TowerCameraMode {
  static snap(camera, aircraftMesh, cs) {
    camera.position.copy(cs.towerPos);
    camera.up.set(0, 1, 0);
    camera.lookAt(aircraftMesh.position.clone().add(new THREE.Vector3(0, 1.5, 0)));
  }

  static updateFixed(camera, anchor, cs) {
    camera.position.copy(anchor.position);
    const rotation = camera.rotation.setFromQuaternion(anchor.quaternion, 'YXZ');
    rotation.set(
      THREE.MathUtils.clamp(rotation.x + cs.towerLookPitch, -1.5, 1.5),
      rotation.y + cs.towerLookYaw,
      rotation.z,
    );
    camera.updateMatrixWorld();
  }

  static update(camera, aircraftMesh, cs) {
    camera.position.copy(cs.towerPos);
    camera.up.set(0, 1, 0);
    if (!cs.towerLookYaw && !cs.towerLookPitch) {
      camera.lookAt(aircraftMesh.position);
      return;
    }
    // Mouse/touch drag swings the view away from the plane-tracking aim.
    const aim = aircraftMesh.position.clone().sub(cs.towerPos);
    const yaw = Math.atan2(aim.x, aim.z) + cs.towerLookYaw;
    const pitch = THREE.MathUtils.clamp(
      Math.atan2(aim.y, Math.hypot(aim.x, aim.z)) + cs.towerLookPitch, -1.5, 1.5);
    const dir = new THREE.Vector3(
      Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    camera.lookAt(cs.towerPos.clone().add(dir.multiplyScalar(100)));
  }
}
