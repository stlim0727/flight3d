import { Euler, Group, Quaternion, Vector3 } from 'three';
import { loadScenarioEntityModel } from './loadScenarioEntityModel.js';

const MAX_ACTIVE = 16;
const DEFAULT_MAX_PENDING = 4;
const MAX_SPAWNS = 64;
const DEG = Math.PI / 180;

function disposeModel(model) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  const images = new Set();
  model.traverse(node => {
    if (!node.isMesh) return;
    geometries.add(node.geometry);
    for (const material of [node.material].flat()) materials.add(material);
  });
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value?.isTexture) textures.add(value);
    }
    material.dispose();
  }
  for (const texture of textures) {
    images.add(texture.image);
    texture.dispose();
  }
  for (const image of images) image?.close?.();
  for (const geometry of geometries) geometry.dispose();
}

export function createScenarioEntities(scene, {
  loadModel = loadScenarioEntityModel,
  maxPending = DEFAULT_MAX_PENDING,
  maxActive = MAX_ACTIVE,
  maxSpawns = MAX_SPAWNS,
  onChange = null,
} = {}) {
  const entities = new Map();
  let elapsed = 0;
  let pending = 0;
  let spawns = 0;

  function remove(key, entity) {
    entities.delete(key);
    entity.abort.abort();
    entity.root.removeFromParent();
    if (entity.model) disposeModel(entity.model);
    onChange?.({ op: 'despawn', id: key });
  }

  // Models face -Z. Heading turns clockwise from above, positive pitch raises
  // the nose and positive roll lowers the right wing.
  function setPose(entity, { x, y, z, headingDeg, pitchDeg = 0, rollDeg = 0 }, duration = 0) {
    const pose = { x, y, z, headingDeg, pitchDeg, rollDeg };
    entity.lastPose = pose;
    const position = new Vector3(x, y, z);
    const rotation = new Quaternion().setFromEuler(new Euler(pitchDeg * DEG, -headingDeg * DEG, -rollDeg * DEG, 'YXZ'));
    if (duration === 0) {
      entity.root.position.copy(position);
      entity.root.quaternion.copy(rotation);
      entity.motion = null;
      return;
    }
    entity.motion = {
      position, rotation, duration, start: elapsed,
      fromPosition: entity.root.position.clone(),
      fromRotation: entity.root.quaternion.clone(),
    };
  }

  async function spawn(key, owner, asset, pose) {
    const entity = { owner, asset, lastPose: null, root: new Group(), abort: new AbortController(), model: null, motion: null };
    entity.root.name = key;
    setPose(entity, pose);
    entities.set(key, entity);
    onChange?.({ op: 'spawn', id: key, asset, pose: entity.lastPose });
    pending++;
    spawns++;
    try {
      const signal = AbortSignal.any([entity.abort.signal, AbortSignal.timeout(15_000)]);
      const model = await loadModel(asset, { signal });
      if (entities.get(key) !== entity || signal.aborted) {
        disposeModel(model);
        if (entities.get(key) === entity) remove(key, entity);
        return;
      }
      entity.model = model;
      const transform = asset.transform;
      if (transform) {
        if (transform.position) model.position.set(...transform.position);
        if (transform.rotationDeg) model.rotation.set(...transform.rotationDeg.map(value => value * DEG));
        if (Number.isFinite(transform.scale)) model.scale.setScalar(transform.scale);
      }
      entity.root.add(model);
      scene.add(entity.root);
    } catch {
      if (entities.get(key) === entity) remove(key, entity);
    } finally {
      pending--;
    }
  }

  return {
    getAnchor(owner, id) {
      return entities.get(`${owner}:${id}`)?.root ?? null;
    },
    snapshot() {
      const items = [];
      for (const [id, entity] of entities) {
        if (!entity.asset?.url || !entity.lastPose) continue;
        items.push({ id, asset: entity.asset, pose: { ...entity.lastPose } });
      }
      return items;
    },
    apply(owner, assets, operations) {
      for (const operation of operations) {
        const key = `${owner}:${operation.id}`;
        const entity = entities.get(key);
        switch (operation.op) {
          case 'spawn':
            if (entity || entities.size >= maxActive || pending >= maxPending || spawns >= maxSpawns) break;
            void spawn(key, owner, assets.find(asset => asset.id === operation.assetId), operation.pose);
            break;
          case 'setPose':
            if (entity) {
              setPose(entity, operation.pose, operation.lerpSec);
              onChange?.({ op: 'setPose', id: key, pose: entity.lastPose });
            }
            break;
          case 'despawn':
            if (entity) remove(key, entity);
            break;
        }
      }
    },
    update(dt) {
      elapsed += dt;
      for (const entity of entities.values()) {
        const { root, motion } = entity;
        if (!motion) continue;
        const fraction = Math.min(1, (elapsed - motion.start) / motion.duration);
        root.position.lerpVectors(motion.fromPosition, motion.position, fraction);
        root.quaternion.slerpQuaternions(motion.fromRotation, motion.rotation, fraction);
        if (fraction === 1) entity.motion = null;
      }
    },
    removeOwner(owner) {
      for (const [key, entity] of entities) {
        if (entity.owner === owner) remove(key, entity);
      }
    },
    dispose() {
      for (const [key, entity] of entities) remove(key, entity);
    },
  };
}
