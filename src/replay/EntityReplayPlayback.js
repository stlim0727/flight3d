import { Euler, Group, Quaternion } from 'three';
import { VesselInstance } from '../environment/AddonVessels.js';
import { loadScenarioEntityModel } from '../addons/loadScenarioEntityModel.js';

const DEG_TO_RAD = Math.PI / 180;
const absoluteUrl = value => typeof value === 'string' && /^https?:\/\//.test(value) && value.length <= 2048;
const finite = value => Number.isFinite(value);

function normalizeAngleDeltaDeg(fromDeg, toDeg) {
  let delta = (toDeg - fromDeg) % 360;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return delta;
}

/**
 * Sample an entity's pose at `timeSec` from its keyframe list, falling back to
 * constant-velocity extrapolation for single-sample vessels.
 */
export function sampleEntityPose(entity, timeSec) {
  const samples = Array.isArray(entity?.samples) ? entity.samples : [];
  if (!samples.length) return null;
  if (samples.length === 1 || timeSec <= samples[0][0]) {
    const [, x, y, z, headingDeg = 0, pitchDeg = 0, rollDeg = 0] = samples[0];
    const elapsed = Math.max(0, timeSec - (entity.startSec ?? samples[0][0]));
    const vx = finite(entity.velocity?.x) ? entity.velocity.x : 0;
    const vz = finite(entity.velocity?.z) ? entity.velocity.z : 0;
    return { x: x + vx * elapsed, y, z: z + vz * elapsed, headingDeg, pitchDeg, rollDeg };
  }
  const last = samples.at(-1);
  if (timeSec >= last[0]) {
    const [, x, y, z, headingDeg = 0, pitchDeg = 0, rollDeg = 0] = last;
    if (entity.kind === 'vessel') {
      const elapsed = Math.max(0, timeSec - last[0]);
      const vx = finite(entity.velocity?.x) ? entity.velocity.x : 0;
      const vz = finite(entity.velocity?.z) ? entity.velocity.z : 0;
      return { x: x + vx * elapsed, y, z: z + vz * elapsed, headingDeg, pitchDeg, rollDeg };
    }
    return { x, y, z, headingDeg, pitchDeg, rollDeg };
  }
  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid][0] <= timeSec) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const span = b[0] - a[0];
  const t = span > 1e-6 ? Math.max(0, Math.min(1, (timeSec - a[0]) / span)) : 0;
  return {
    x: a[1] + (b[1] - a[1]) * t,
    y: a[2] + (b[2] - a[2]) * t,
    z: a[3] + (b[3] - a[3]) * t,
    headingDeg: (a[4] ?? 0) + normalizeAngleDeltaDeg(a[4] ?? 0, b[4] ?? 0) * t,
    pitchDeg: (a[5] ?? 0) + ((b[5] ?? 0) - (a[5] ?? 0)) * t,
    rollDeg: (a[6] ?? 0) + ((b[6] ?? 0) - (a[6] ?? 0)) * t,
  };
}

/**
 * Convert legacy `metadata.vessels` entries into the unified entity format so
 * ReplayDirector replays every old and new track through one code path.
 */
export function normalizeReplayEntities(metadata) {
  const result = [];
  const seenIds = new Set();
  if (Array.isArray(metadata?.entities)) {
    for (const item of metadata.entities) {
      if (!item || typeof item.id !== 'string' || !absoluteUrl(item.asset?.url)
        || !Array.isArray(item.samples) || !item.samples.length) continue;
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      result.push(item);
    }
  }
  if (Array.isArray(metadata?.vessels)) {
    for (const item of metadata.vessels) {
      if (!item || typeof item.id !== 'string' || seenIds.has(item.id)) continue;
      const model = item.descriptor?.model;
      if (!absoluteUrl(model?.url) || typeof model?.sha256 !== 'string'
        || !finite(item.x) || !finite(item.y) || !finite(item.z)
        || !finite(item.velocity?.x) || !finite(item.velocity?.z)
        || !finite(item.headingDeg) || !finite(item.startSec)) continue;
      seenIds.add(item.id);
      result.push({
        id: item.id,
        kind: 'vessel',
        faction: item.faction,
        asset: { url: model.url, sha256: model.sha256 },
        descriptor: item.descriptor,
        startSec: item.startSec,
        velocity: { x: item.velocity.x, z: item.velocity.z },
        samples: [[item.startSec, item.x, item.y, item.z, item.headingDeg, 0, 0]],
      });
    }
  }
  return result;
}

function disposeTree(object, layer) {
  if (!object) return;
  if (typeof layer?._disposeObjectTree === 'function') {
    layer._disposeObjectTree(object);
    return;
  }
  object.traverse(node => {
    if (!node.isMesh) return;
    node.geometry?.dispose?.();
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of materials) {
      if (!material) continue;
      for (const value of Object.values(material)) {
        if (value?.isTexture) value.dispose?.();
      }
      material.dispose?.();
    }
  });
}

function createVesselEntityPlayback(layer, entity, { createLoader = null } = {}) {
  const asset = entity.asset;
  if (!layer || !absoluteUrl(asset?.url)) return null;
  const startSec = finite(entity.startSec) ? entity.startSec : 0;
  const endSec = finite(entity.endSec) ? entity.endSec : null;
  const firstPose = sampleEntityPose(entity, startSec);
  if (!firstPose) return null;
  const descriptor = entity.descriptor ?? { id: entity.id, model: { url: asset.url, sha256: asset.sha256 } };
  const instance = new VesselInstance({
    id: entity.id,
    descriptor,
    faction: entity.faction ?? 'neutral',
    x: firstPose.x,
    y: firstPose.y,
    z: firstPose.z,
    headingDeg: firstPose.headingDeg,
    speedKnots: 0,
  });
  instance.velocity = {
    x: finite(entity.velocity?.x) ? entity.velocity.x : 0,
    y: 0,
    z: finite(entity.velocity?.z) ? entity.velocity.z : 0,
  };
  const previous = layer.vessels.find(item => item.id === instance.id);
  if (previous) layer.vessels.splice(layer.vessels.indexOf(previous), 1);
  layer.vessels.push(instance);

  const root = new Group();
  root.name = `AddonVessel_${instance.id}`;
  root.rotation.order = 'YXZ';
  root.position.set(firstPose.x, firstPose.y, firstPose.z);
  root.rotation.y = -firstPose.headingDeg * DEG_TO_RAD;
  const previousView = layer.views.get(instance.id);
  if (previousView) {
    previousView.removeFromParent?.();
    disposeTree(previousView, layer);
  }
  layer.group.add(root);
  layer.views.set(instance.id, root);

  const loader = createLoader?.() ?? layer._loader ?? null;
  let disposed = false;
  if (loader) {
    // Always register the asset SHA-256 pin before loading so replays work even
    // when imported or played outside the original scenario session.
    const pin = { url: asset.url, ...(asset.sha256 ? { sha256: asset.sha256 } : {}) };
    if (typeof layer.pinAsset === 'function') {
      layer.pinAsset(pin);
    } else if (layer._assetPins && layer._loader === loader) {
      layer._assetPins.set(asset.url, pin);
      layer._loader.assetForUrl = url => layer._assetPins.get(url) ?? null;
    }
    loader.load(asset.url, gltf => {
      if (disposed || layer.views.get(instance.id) !== root) {
        disposeTree(gltf.scene, layer);
        return;
      }
      gltf.scene.traverse(node => {
        if (node.isMesh) { node.castShadow = true; node.receiveShadow = true; }
      });
      root.add(gltf.scene);
    }, undefined, error => console.error(`Replay vessel GLB failed to load (${instance.id}):`, error));
  }

  return {
    instance,
    root,
    seek(timeSec) {
      const visible = timeSec >= startSec && (endSec === null || timeSec < endSec);
      root.visible = visible;
      const pose = sampleEntityPose(entity, Math.max(startSec, timeSec));
      if (!pose) return;
      instance.position.x = pose.x;
      instance.position.y = pose.y;
      instance.position.z = pose.z;
      instance.headingDeg = pose.headingDeg;
      root.position.set(pose.x, pose.y, pose.z);
      root.rotation.y = -pose.headingDeg * DEG_TO_RAD;
    },
    dispose() {
      disposed = true;
      const index = layer.vessels.indexOf(instance);
      if (index >= 0) layer.vessels.splice(index, 1);
      if (layer.views.get(instance.id) === root) layer.views.delete(instance.id);
      disposeTree(root, layer);
      root.removeFromParent();
    },
  };
}

function createObjectEntityPlayback(scene, entity, { loadModel = loadScenarioEntityModel } = {}) {
  const asset = entity.asset;
  if (!scene || !absoluteUrl(asset?.url)) return null;
  const startSec = finite(entity.startSec) ? entity.startSec : 0;
  const endSec = finite(entity.endSec) ? entity.endSec : null;
  const firstPose = sampleEntityPose(entity, startSec);
  if (!firstPose) return null;

  const root = new Group();
  root.name = `ReplayEntity_${entity.id}`;
  const abort = new AbortController();
  let disposed = false;
  const euler = new Euler();
  const quat = new Quaternion();

  const applyPose = pose => {
    root.position.set(pose.x, pose.y, pose.z);
    euler.set((pose.pitchDeg ?? 0) * DEG_TO_RAD, -(pose.headingDeg ?? 0) * DEG_TO_RAD, -(pose.rollDeg ?? 0) * DEG_TO_RAD, 'YXZ');
    quat.setFromEuler(euler);
    root.quaternion.copy(quat);
  };
  applyPose(firstPose);
  scene.add(root);

  void (async () => {
    try {
      const model = await loadModel(asset, { signal: abort.signal });
      if (disposed || abort.signal.aborted) {
        disposeTree(model);
        return;
      }
      const t = asset.transform;
      if (t) {
        if (t.position) model.position.set(...t.position);
        if (t.rotationDeg) model.rotation.set(...t.rotationDeg.map(v => v * DEG_TO_RAD));
        if (Number.isFinite(t.scale)) model.scale.setScalar(t.scale);
      }
      root.add(model);
    } catch (error) {
      if (!disposed) console.error(`Replay entity GLB failed to load (${entity.id}):`, error);
    }
  })();

  return {
    root,
    seek(timeSec) {
      const visible = timeSec >= startSec && (endSec === null || timeSec < endSec);
      root.visible = visible;
      const pose = sampleEntityPose(entity, Math.max(startSec, timeSec));
      if (pose) applyPose(pose);
    },
    dispose() {
      disposed = true;
      abort.abort();
      disposeTree(root);
      root.removeFromParent();
    },
  };
}

/**
 * Unified playback controller for every recorded world entity (addon vessels,
 * carriers, and script-spawned GLB objects) in a replay track.
 */
export function createEntityReplayPlayback({ scene = null, vesselLayer = null, metadata = null, createLoader = null, loadModel = loadScenarioEntityModel } = {}) {
  const entries = normalizeReplayEntities(metadata);
  const items = entries.map(entity => (
    entity.kind === 'vessel'
      ? createVesselEntityPlayback(vesselLayer, entity, { createLoader })
      : createObjectEntityPlayback(scene, entity, { loadModel })
  )).filter(Boolean);

  return {
    count: items.length,
    items,
    seek(timeSec) {
      for (const item of items) item.seek(timeSec);
    },
    dispose() {
      for (const item of items) item.dispose();
      items.length = 0;
    },
  };
}
