import * as THREE from 'three';
import { CameraSystem } from '../cameras/CameraSystem.js';

const COCKPIT_OCCLUSION_LAYER = 5;
const CUBEMAP_FACE_SIZE = 128;
const COCKPIT_RAY_NEAR_M = 0.05;
const COCKPIT_RAY_FAR_M = 40;
// Re-bake only after a meaningful seat/POV shift (>15 cm) rather than small G-force head sway.
const EYE_MOVE_REBAKE_DIST_M = 0.15;
const EYE_MOVE_REBAKE_DIST_SQ = EYE_MOVE_REBAKE_DIST_M * EYE_MOVE_REBAKE_DIST_M;
const EYE_MOVE_REBAKE_MS = 500;

// Orthonormal right-handed cube face bases in aircraft-local space:
// forward × up = right, so camera local axes are (+X = right, +Y = up, +Z = -forward).
export const COCKPIT_CUBE_FACES = Object.freeze([
  Object.freeze({ name: '+X', forward: [1, 0, 0], up: [0, 1, 0], right: [0, 0, 1] }),
  Object.freeze({ name: '-X', forward: [-1, 0, 0], up: [0, 1, 0], right: [0, 0, -1] }),
  Object.freeze({ name: '+Y', forward: [0, 1, 0], up: [0, 0, 1], right: [1, 0, 0] }),
  Object.freeze({ name: '-Y', forward: [0, -1, 0], up: [0, 0, -1], right: [1, 0, 0] }),
  Object.freeze({ name: '+Z', forward: [0, 0, 1], up: [0, 1, 0], right: [-1, 0, 0] }),
  Object.freeze({ name: '-Z', forward: [0, 0, -1], up: [0, 1, 0], right: [1, 0, 0] }),
]);

const FACE_QUATERNIONS = COCKPIT_CUBE_FACES.map(({ right, up, forward }) => {
  const m = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(...right),
    new THREE.Vector3(...up),
    new THREE.Vector3(-forward[0], -forward[1], -forward[2]),
  );
  return new THREE.Quaternion().setFromRotationMatrix(m);
});

/** True when a Three.js material renders opaque geometry that visually blocks exterior scenery. */
export function isOpaqueOccluderMaterial(material) {
  if (!material) return false;
  if (material.visible === false) return false;
  if (material.colorWrite === false || material.depthWrite === false) return false;
  if (material.transparent || (Number.isFinite(material.opacity) && material.opacity < 0.95)) return false;
  return true;
}

/** True when at least one material slot on a mesh is an opaque occluder. */
export function meshHasOpaqueOccluder(mesh) {
  if (!mesh?.isMesh || !mesh.geometry || !mesh.material) return false;
  if (Array.isArray(mesh.material)) {
    return mesh.material.some(isOpaqueOccluderMaterial);
  }
  return isOpaqueOccluderMaterial(mesh.material);
}

/**
 * Sample a 6-face cubemap occlusion mask along an aircraft-local direction vector.
 * Each face buffer stores `size * size` bytes in WebGL bottom-to-top row order
 * (`py = 0` at `ndcY = -1`, `py = size - 1` at `ndcY = +1`).
 */
export function sampleCockpitCubemapMask(mask, localDir) {
  if (!mask || !mask.faces || mask.faces.length !== 6 || !mask.size) return false;
  const x = localDir.x;
  const y = localDir.y;
  const z = localDir.z;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  if (ax < 1e-8 && ay < 1e-8 && az < 1e-8) return false;

  let faceIndex;
  let u;
  let v;
  if (ax >= ay && ax >= az) {
    if (x > 0) {
      faceIndex = 0; // +X
      u = z / x;
      v = y / x;
    } else {
      faceIndex = 1; // -X
      u = z / x; // (-z) / (-x)
      v = y / -x;
    }
  } else if (ay >= ax && ay >= az) {
    if (y > 0) {
      faceIndex = 2; // +Y
      u = x / y;
      v = z / y;
    } else {
      faceIndex = 3; // -Y
      u = x / -y;
      v = z / y; // (-z) / (-y)
    }
  } else if (z > 0) {
    faceIndex = 4; // +Z
    u = -x / z;
    v = y / z;
  } else {
    faceIndex = 5; // -Z (forward)
    u = x / -z;
    v = y / -z;
  }

  const size = mask.size;
  const px = Math.min(size - 1, Math.max(0, Math.floor((u * 0.5 + 0.5) * size)));
  const py = Math.min(size - 1, Math.max(0, Math.floor((v * 0.5 + 0.5) * size)));
  return mask.faces[faceIndex][py * size + px] >= 128;
}

/**
 * Ray-march the terrain height field along the line of sight from `cameraPos`
 * to `targetPos`. Returns true when intervening terrain rises above the ray.
 */
export function isTerrainOccluded(cameraPos, targetPos, terrain, options = {}) {
  if (!cameraPos || !targetPos || !terrain || typeof terrain.getHeight !== 'function') return false;
  const dx = targetPos.x - cameraPos.x;
  const dy = targetPos.y - cameraPos.y;
  const dz = targetPos.z - cameraPos.z;
  const horizDist = Math.hypot(dx, dz);
  const dist = Math.hypot(horizDist, dy);
  if (!Number.isFinite(dist) || dist < 50 || horizDist < 20) return false;

  const clearanceM = Number.isFinite(options.clearanceM) ? options.clearanceM : 2.5;
  const maxSamples = Number.isFinite(options.maxSamples) ? options.maxSamples : 84;
  const startDist = Math.min(35, dist * 0.05);
  const endMargin = Math.min(75, Math.max(20, dist * 0.025));
  const endDist = dist - endMargin;
  if (endDist <= startDist) return false;

  const minStep = 30;
  const maxStep = Math.max(160, (endDist - startDist) / Math.max(1, maxSamples));
  let d = startDist;
  while (d < endDist) {
    const t = d / dist;
    const groundY = terrain.getHeight(cameraPos.x + dx * t, cameraPos.z + dz * t);
    if (Number.isFinite(groundY) && groundY > cameraPos.y + dy * t + clearanceM) {
      return true;
    }
    d += Math.min(maxStep, Math.max(minStep, d * 0.045));
  }

  const tEnd = endDist / dist;
  const endGroundY = terrain.getHeight(cameraPos.x + dx * tEnd, cameraPos.z + dz * tEnd);
  return Number.isFinite(endGroundY) && endGroundY > cameraPos.y + dy * tEnd + clearanceM;
}

function collectVisibleOpaqueMeshes(root, out = []) {
  if (!root || root.visible === false) return out;
  if (root.isMesh && meshHasOpaqueOccluder(root)) {
    out.push(root);
  }
  const children = root.children;
  if (children) {
    for (let i = 0; i < children.length; i++) {
      collectVisibleOpaqueMeshes(children[i], out);
    }
  }
  return out;
}

/**
 * Caches a lightweight 6-face cubemap visibility mask for the active 3D cockpit
 * so per-frame landmark occlusion tests run in O(1) even on ~1M-triangle GLB decks.
 * Falls back to a Three.js Raycaster in headless/unit-test environments without WebGL.
 */
export class CockpitOcclusionMask {
  constructor(faceSize = CUBEMAP_FACE_SIZE) {
    this.faceSize = faceSize;
    this._target = null;
    this._rgba = null;
    this._bakeCamera = new THREE.PerspectiveCamera(90, 1, COCKPIT_RAY_NEAR_M, COCKPIT_RAY_FAR_M);
    this._bakeCamera.layers.set(COCKPIT_OCCLUSION_LAYER);
    this._mask = null;
    this._faces = null;
    this._structuralKey = '';
    this._aircraftRef = null;
    this._lastBakeMs = -Infinity;

    this._invAircraftMatrix = new THREE.Matrix4();
    this._aircraftWorldQuat = new THREE.Quaternion();
    this._invAircraftWorldQuat = new THREE.Quaternion();
    this._eyeLocal = new THREE.Vector3();
    this._bakedEyeLocal = new THREE.Vector3(Infinity, Infinity, Infinity);
    this._worldDir = new THREE.Vector3();
    this._localDir = new THREE.Vector3();
    this._clearColor = new THREE.Color();
    this._raycaster = new THREE.Raycaster();
    this._raycaster.near = COCKPIT_RAY_NEAR_M;
    this._raycaster.far = COCKPIT_RAY_FAR_M;

    this._whiteMaterials = new Map();
    this._invisibleMaterial = new THREE.MeshBasicMaterial({ visible: false });
  }

  _whiteMaterialForSide(side) {
    const key = side ?? THREE.FrontSide;
    let mat = this._whiteMaterials.get(key);
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: key, fog: false, toneMapped: false });
      this._whiteMaterials.set(key, mat);
    }
    return mat;
  }

  _overrideMaterialFor(material) {
    if (Array.isArray(material)) {
      return material.map(slot => (isOpaqueOccluderMaterial(slot)
        ? this._whiteMaterialForSide(slot.side)
        : this._invisibleMaterial));
    }
    return this._whiteMaterialForSide(material.side);
  }

  _bakeFromWebGL(sim) {
    const { renderer, scene, camera, aircraft } = sim;
    const size = this.faceSize;
    if (!this._target) {
      this._target = new THREE.WebGLRenderTarget(size, size, {
        depthBuffer: true,
        stencilBuffer: false,
        generateMipmaps: false,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
      });
      this._rgba = new Uint8Array(size * size * 4);
    }

    if (!this._faces) {
      this._faces = Array.from({ length: 6 }, () => new Uint8Array(size * size));
    }
    const faces = this._faces;
    const meshes = collectVisibleOpaqueMeshes(aircraft.group);
    if (meshes.length === 0) {
      for (const face of faces) face.fill(0);
      this._mask = { size, faces };
      return;
    }

    const savedMeshes = meshes.map(mesh => ({
      mesh,
      material: mesh.material,
      frustumCulled: mesh.frustumCulled,
      layersMask: mesh.layers.mask,
    }));

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevShadowAuto = renderer.shadowMap?.autoUpdate;
    const prevShadowDirty = renderer.shadowMap?.needsUpdate;
    const prevBackground = scene.background;
    const prevFog = scene.fog;
    const prevOverride = scene.overrideMaterial;
    const prevClearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this._clearColor);

    try {
      for (const entry of savedMeshes) {
        entry.mesh.material = this._overrideMaterialFor(entry.material);
        entry.mesh.frustumCulled = false;
        entry.mesh.layers.enable(COCKPIT_OCCLUSION_LAYER);
      }

      scene.background = null;
      scene.fog = null;
      scene.overrideMaterial = null;
      renderer.autoClear = false;
      if (renderer.shadowMap) {
        renderer.shadowMap.autoUpdate = false;
        renderer.shadowMap.needsUpdate = false;
      }
      renderer.setRenderTarget(this._target);
      renderer.setClearColor(0x000000, 0);

      aircraft.group.getWorldQuaternion(this._aircraftWorldQuat);
      this._bakeCamera.position.copy(camera.position);

      for (let f = 0; f < 6; f++) {
        this._bakeCamera.quaternion.copy(this._aircraftWorldQuat).multiply(FACE_QUATERNIONS[f]);
        this._bakeCamera.updateMatrixWorld(true);
        renderer.clear(true, true, false);
        renderer.render(scene, this._bakeCamera);
        renderer.readRenderTargetPixels(this._target, 0, 0, size, size, this._rgba);
        const dst = faces[f];
        const rgba = this._rgba;
        for (let i = 0; i < dst.length; i++) {
          dst[i] = rgba[i * 4];
        }
      }
      this._mask = { size, faces };
    } finally {
      for (const entry of savedMeshes) {
        entry.mesh.material = entry.material;
        entry.mesh.frustumCulled = entry.frustumCulled;
        entry.mesh.layers.mask = entry.layersMask;
      }
      scene.background = prevBackground;
      scene.fog = prevFog;
      scene.overrideMaterial = prevOverride;
      renderer.setClearColor(this._clearColor, prevClearAlpha);
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      if (renderer.shadowMap) {
        renderer.shadowMap.autoUpdate = prevShadowAuto;
        renderer.shadowMap.needsUpdate = prevShadowDirty;
      }
    }
  }

  _canUseWebGLBake(sim) {
    return Boolean(
      sim?.renderer
      && typeof sim.renderer.render === 'function'
      && typeof sim.renderer.readRenderTargetPixels === 'function'
      && typeof sim.renderer.getRenderTarget === 'function'
      && sim.scene,
    );
  }

  _raycastFallback(sim, targetPos) {
    const { camera, aircraft } = sim;
    this._worldDir.copy(targetPos).sub(camera.position);
    const dist = this._worldDir.length();
    if (!Number.isFinite(dist) || dist <= COCKPIT_RAY_NEAR_M) return false;
    this._worldDir.divideScalar(dist);

    const meshes = collectVisibleOpaqueMeshes(aircraft.group);
    if (meshes.length === 0) return false;

    this._raycaster.far = Math.min(dist, COCKPIT_RAY_FAR_M);
    this._raycaster.set(camera.position, this._worldDir);
    const hits = this._raycaster.intersectObjects(meshes, false);
    for (const hit of hits) {
      const mat = hit.object?.material;
      if (Array.isArray(mat)) {
        const slot = mat[hit.face?.materialIndex ?? 0];
        if (isOpaqueOccluderMaterial(slot)) return true;
      } else if (isOpaqueOccluderMaterial(mat)) {
        return true;
      }
    }
    return false;
  }

  isTargetOccluded(sim, targetPos) {
    const aircraft = sim?.aircraft;
    const camera = sim?.camera;
    if (!aircraft?.group || aircraft.group.visible === false || !camera) return false;

    aircraft.group.updateMatrixWorld();

    if (!this._canUseWebGLBake(sim)) {
      return this._raycastFallback(sim, targetPos);
    }

    this._invAircraftMatrix.copy(aircraft.group.matrixWorld).invert();
    this._eyeLocal.copy(camera.position).applyMatrix4(this._invAircraftMatrix);

    const structuralKey = [
      Boolean(aircraft.modelLoaded),
      Boolean(aircraft.cockpit?.gltfCockpitLoaded),
      Boolean(aircraft.cockpit?.group?.visible),
      Boolean(aircraft.gltfGroup?.visible),
      Boolean(aircraft.cockpit?.yokesVisible),
      aircraft.breakupVersion ?? 0,
      Boolean(aircraft.isCockpit),
    ].join('|');
    const structuralChanged = this._aircraftRef !== aircraft || this._structuralKey !== structuralKey;
    const eyeChanged = !Number.isFinite(this._bakedEyeLocal.x)
      || this._bakedEyeLocal.distanceToSquared(this._eyeLocal) >= EYE_MOVE_REBAKE_DIST_SQ;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();

    if (!this._mask || structuralChanged || (eyeChanged && now - this._lastBakeMs >= EYE_MOVE_REBAKE_MS)) {
      this._aircraftRef = aircraft;
      this._structuralKey = structuralKey;
      this._bakedEyeLocal.copy(this._eyeLocal);
      this._lastBakeMs = now;
      this._bakeFromWebGL(sim);
    }

    if (!this._mask) return false;
    aircraft.group.getWorldQuaternion(this._aircraftWorldQuat);
    this._invAircraftWorldQuat.copy(this._aircraftWorldQuat).invert();
    this._localDir.copy(targetPos).sub(camera.position).applyQuaternion(this._invAircraftWorldQuat);
    return sampleCockpitCubemapMask(this._mask, this._localDir);
  }

  dispose() {
    this._target?.dispose();
    this._target = null;
    this._rgba = null;
    this._faces = null;
    this._mask = null;
    this._bakedEyeLocal.set(Infinity, Infinity, Infinity);
    for (const mat of this._whiteMaterials.values()) mat.dispose();
    this._whiteMaterials.clear();
    this._invisibleMaterial?.dispose();
  }
}

/** True when a projected landmark is hidden behind the active cockpit (2D photo or 3D deck). */
export function isCockpitOccluded(sim, targetPos, clip, cockpitMask) {
  if (!sim) return false;
  const mode = sim.cameraSystem?.mode;
  const isCockpitView = mode !== undefined
    ? mode === CameraSystem.MODES.COCKPIT
    : Boolean(sim.cockpitPhotoOverlay?.enabled || sim.aircraft?.isCockpit);
  if (!isCockpitView) return false;

  if (sim.cockpitPhotoOverlay?.enabled && typeof sim.cockpitPhotoOverlay.isScreenPointOccluded === 'function') {
    return Boolean(sim.cockpitPhotoOverlay.isScreenPointOccluded(clip.x, clip.y));
  }
  if (cockpitMask && sim.aircraft?.group) {
    return cockpitMask.isTargetOccluded(sim, targetPos);
  }
  return false;
}

/** Combined landmark visibility check against both cockpit occlusion and terrain height relief. */
export function isLandmarkOccluded(sim, targetPos, clip, cockpitMask) {
  if (isCockpitOccluded(sim, targetPos, clip, cockpitMask)) return true;
  return isTerrainOccluded(sim?.camera?.position, targetPos, sim?.currentTerrain);
}
