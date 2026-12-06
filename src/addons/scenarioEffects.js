import { CylinderGeometry, Mesh, MeshBasicMaterial, RingGeometry, SphereGeometry, Vector3 } from 'three';

const UP = new Vector3(0, 1, 0);

export function createScenarioEffects(scene) {
  const pools = {
    puff: { limit: 64, slots: [], geometry: new SphereGeometry(1, 8, 6) },
    beam: {
      limit: 64,
      slots: [],
      geometry: new CylinderGeometry(1, 1, 1, 6, 1, true),
      tracerGeometry: new CylinderGeometry(1, 0.12, 1, 6, 1, true),
    },
    decal: { limit: 16, slots: [], geometry: new RingGeometry(0.7, 1, 24).rotateX(-Math.PI / 2) },
  };

  function release(slot) {
    slot.owner = null;
    slot.mesh.visible = false;
  }

  function emit(owner, spec) {
    const pool = pools[spec.kind];
    let slot = pool.slots.find(item => item.owner === null);
    if (!slot) {
      if (pool.slots.length >= pool.limit) return;
      const mesh = new Mesh(pool.geometry, new MeshBasicMaterial({ transparent: true, depthWrite: false }));
      scene.add(mesh);
      slot = { mesh };
      pool.slots.push(slot);
    }
    const { mesh } = slot;
    Object.assign(slot, { owner, age: 0, life: spec.lifetimeSec, size: spec.sizeM, trailM: spec.trailM });
    mesh.material.color.set(spec.color);
    mesh.material.opacity = 0.65;
    mesh.position.copy(spec.position);
    mesh.scale.setScalar(spec.sizeM);
    if (spec.kind === 'beam') {
      mesh.geometry = spec.trailM === undefined ? pool.geometry : pool.tracerGeometry;
      const axis = new Vector3().copy(spec.end).sub(mesh.position);
      const distance = axis.length();
      axis.normalize();
      mesh.quaternion.setFromUnitVectors(UP, axis);
      if (spec.trailM === undefined) {
        mesh.position.addScaledVector(axis, distance / 2);
        mesh.scale.y = distance;
      } else {
        mesh.scale.x *= 1 / 3;
        mesh.scale.z *= 1 / 3;
        slot.origin = spec.position;
        slot.axis = axis;
        slot.distance = distance;
        mesh.scale.y = 0;
      }
    }
    if (spec.kind === 'decal') mesh.position.y += 0.03;
    mesh.visible = true;
  }

  return {
    emit,
    update(dt) {
      for (const [kind, pool] of Object.entries(pools)) {
        for (const slot of pool.slots) {
          if (slot.owner === null) continue;
          slot.age += dt;
          const progress = slot.age / slot.life;
          if (progress >= 1) {
            release(slot);
            continue;
          }
          slot.mesh.material.opacity = 0.65 * (1 - progress);
          if (kind === 'beam' && slot.trailM !== undefined) {
            const head = slot.distance * progress;
            const length = Math.min(head, slot.trailM);
            slot.mesh.position.copy(slot.origin).addScaledVector(slot.axis, head - length / 2);
            slot.mesh.scale.y = length;
            slot.mesh.material.opacity = 0.6 * (1 - progress);
          }
          if (kind === 'puff') slot.mesh.scale.setScalar(slot.size * (1 + progress));
        }
      }
    },
    removeOwner(owner) {
      for (const { slots } of Object.values(pools)) {
        for (const slot of slots) if (slot.owner === owner) release(slot);
      }
    },
    dispose() {
      for (const { geometry, tracerGeometry, slots } of Object.values(pools)) {
        for (const { mesh } of slots) {
          mesh.removeFromParent();
          mesh.material.dispose();
        }
        slots.length = 0;
        geometry.dispose();
        tracerGeometry?.dispose();
      }
    },
  };
}
