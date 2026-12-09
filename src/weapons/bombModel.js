import * as THREE from 'three';
import { getDefaultVerifiedGltfLoader } from '../aircraft/verifiedGltfLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const FORWARD = new THREE.Vector3(0, 0, -1);
const templates = new Map();
const pending = new Map();

function loaderFor(asset, verifiedGltfLoader) {
  const Loader = verifiedGltfLoader ?? getDefaultVerifiedGltfLoader();
  const loader = Loader ? new Loader() : new GLTFLoader();
  if (Loader) loader.assetForUrl = url => (asset && url === asset.url ? asset : null);
  return loader;
}

/** Normalize a downloaded store to the pack convention: -Z nose, Y up, lengthM long. */
export function normalizeBombModel(scene, lengthM = 2.5) {
  const model = scene.clone(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const longest = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(longest) || longest <= 0) return null;
  // Quaternius' bomb points along +X; a +Z-pointing model rotates 180°.
  const alongX = size.x >= size.z;
  const forwardAxis = alongX ? size.x : size.z;
  const girth = Math.max(size.y, alongX ? size.z : size.x, 0.01);
  // Scale before rotation: forward axis → lengthM, both girth axes → 0.36·lengthM.
  const sx = alongX ? lengthM / forwardAxis : 0.36 * lengthM / girth;
  const sy = 0.36 * lengthM / girth;
  const sz = alongX ? 0.36 * lengthM / girth : lengthM / forwardAxis;
  model.scale.multiply(new THREE.Vector3(sx, sy, sz));
  model.position.set(-center.x * sx, -center.y * sy, -center.z * sz);
  const group = new THREE.Group();
  group.add(model);
  group.rotateY(alongX ? -Math.PI / 2 : Math.PI);
  group.updateMatrixWorld(true);
  group.userData.forward = FORWARD.clone();
  group.userData.sharedBombTemplate = true;
  return group;
}

export function loadBombModel(asset, { verifiedGltfLoader = null, lengthM = 2.5 } = {}) {
  if (!asset?.url || !asset?.sha256) return Promise.resolve(null);
  const key = `${asset.url}#${asset.sha256}#${lengthM}`;
  if (templates.has(key)) return Promise.resolve(templates.get(key));
  if (pending.has(key)) return pending.get(key);
  const task = (async () => {
    if (typeof window === 'undefined') return null;
    try {
      const gltf = await loaderFor(asset, verifiedGltfLoader).loadAsync(asset.url);
      const scene = gltf.scene ?? gltf.scenes?.[0];
      if (!scene) return null;
      const template = normalizeBombModel(scene, lengthM);
      if (template) templates.set(key, template);
      return template;
    } catch {
      // Missing or unverifiable model falls back to the procedural bomb.
      return null;
    }
  })();
  pending.set(key, task);
  return task.finally(() => pending.delete(key));
}
