import { Group } from 'three';
import { VesselInstance } from '../environment/AddonVessels.js';

const DEG_TO_RAD = Math.PI / 180;
const absoluteUrl = value => typeof value === 'string' && /^https?:\/\//.test(value) && value.length <= 2048;
const finite = value => Number.isFinite(value);

/** A replay-owned hull: no collision/deck ownership, only the recorded GLB and motion. */
export function createCarrierHullPlayback(layer, track, { createLoader = null } = {}) {
  const { descriptor, placement, velocity, headingDeg, startSec } = track ?? {};
  if (!layer || !descriptor || !placement || !absoluteUrl(descriptor.model?.url)
    || typeof descriptor.model?.sha256 !== 'string' || !finite(velocity?.x) || !finite(velocity?.z)
    || !finite(headingDeg) || !finite(startSec) || !finite(placement.x) || !finite(placement.y)
    || !finite(placement.z)) return null;
  const instance = new VesselInstance({
    id: placement.id, descriptor, faction: placement.faction,
    x: placement.x, y: placement.y, z: placement.z, headingDeg, speedKnots: 0,
  });
  instance.velocity = { x: velocity.x, y: 0, z: velocity.z };
  const previous = layer.vessels.find(item => item.id === instance.id);
  if (previous) layer.vessels.splice(layer.vessels.indexOf(previous), 1);
  layer.vessels.push(instance);
  const root = new Group();
  root.name = `AddonVessel_${instance.id}`;
  root.rotation.y = -headingDeg * DEG_TO_RAD;
  root.position.set(instance.position.x, instance.position.y, instance.position.z);
  layer.group.add(root);
  layer.views.set(instance.id, root);
  const loader = createLoader?.() ?? layer._loader ?? null;
  let disposed = false;
  if (loader) {
    if (typeof layer.pinAsset === 'function') {
      layer.pinAsset(descriptor.model);
    } else if (layer._assetPins && layer._loader === loader) {
      layer._assetPins.set(descriptor.model.url, descriptor.model);
      layer._loader.assetForUrl = url => layer._assetPins.get(url) ?? null;
    }
    loader.load(descriptor.model.url, gltf => {
      if (disposed || layer.views.get(instance.id) !== root) {
        layer._disposeObjectTree(gltf.scene);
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
      const elapsed = Math.max(0, timeSec - startSec);
      root.visible = timeSec >= startSec;
      instance.position.x = placement.x + velocity.x * elapsed;
      instance.position.z = placement.z + velocity.z * elapsed;
      instance.position.y = placement.y;
      root.position.set(instance.position.x, instance.position.y, instance.position.z);
    },
    dispose() {
      disposed = true;
      const index = layer.vessels.indexOf(instance);
      if (index >= 0) layer.vessels.splice(index, 1);
      if (layer.views.get(instance.id) === root) layer.views.delete(instance.id);
      layer._disposeObjectTree(root);
      root.removeFromParent();
    },
  };
}
