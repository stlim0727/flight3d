import * as THREE from 'three';

const toBody = new THREE.Matrix4();
const toLocal = new THREE.Matrix3();
const rootInverse = new THREE.Matrix4();
const vertex = new THREE.Vector3();
const offset = new THREE.Vector3();
const sphere = new THREE.Sphere();

/**
 * Draws the lasting obstacle dents (#1297) on the aircraft model with the same
 * displacement field that moves the collision probes. Points are taken into
 * the aircraft body frame (the root group's local frame, where the probes
 * live), displaced there and written back in each mesh's own frame.
 *
 * Only meshes a dent reaches get their own copy of the geometry, so a shared
 * buffer (cockpit, remote or replay aircraft) is never bent; reset restores
 * the originals. Skinned, instanced and batched meshes, and the C172 struts
 * that rewrite their own buffers (`userData.flexible`), are left alone.
 */
export class AirframeDents {
  constructor() {
    this.meshes = new Map();
  }

  apply(root, offsetAt, dents) {
    if (!root || !dents?.length) return;
    root.updateWorldMatrix(true, true);
    rootInverse.copy(root.matrixWorld).invert();
    root.traverse(mesh => {
      if (!mesh.isMesh || mesh.isSkinnedMesh || mesh.isInstancedMesh || mesh.isBatchedMesh || mesh.userData?.flexible) return;
      const entry = this.meshes.get(mesh);
      const source = entry?.original ?? mesh.geometry;
      const position = source?.attributes?.position;
      if (!position || position.isInterleavedBufferAttribute) return;
      toBody.multiplyMatrices(rootInverse, mesh.matrixWorld);
      if (!entry) {
        source.boundingSphere ?? source.computeBoundingSphere();
        sphere.copy(source.boundingSphere).applyMatrix4(toBody);
        if (!dents.some(d => d.center.distanceTo(sphere.center) < d.radius + sphere.radius)) return;
      }
      const geometry = entry?.geometry ?? source.clone();
      if (!entry) {
        this.meshes.set(mesh, { original: source, geometry });
        mesh.geometry = geometry;
      }
      toLocal.setFromMatrix4(toBody).invert();
      const target = geometry.attributes.position;
      for (let i = 0; i < position.count; i++) {
        vertex.fromBufferAttribute(position, i);
        offsetAt(vertex.applyMatrix4(toBody), offset);
        vertex.fromBufferAttribute(position, i);
        if (offset.lengthSq() > 0) vertex.add(offset.applyMatrix3(toLocal));
        target.setXYZ(i, vertex.x, vertex.y, vertex.z);
      }
      target.needsUpdate = true;
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
    });
  }

  reset() {
    for (const [mesh, { original, geometry }] of this.meshes) {
      if (mesh.geometry === geometry) mesh.geometry = original;
      geometry.dispose();
    }
    this.meshes.clear();
  }
}
