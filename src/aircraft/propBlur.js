import * as THREE from 'three';

// Individual blades are only readable while the shaft turns slowly (start-up
// and shutdown). Above that, frame sampling makes real-RPM blades appear to
// crawl, stop or reverse, so the hand-off to the blur disc must finish before
// idle (700 rpm) instead of lingering across the whole power range.
const BLUR_START_RPM = 300;
const BLUR_FULL_RPM = 600;
const IDLE_BLUR_OPACITY = 0.42;
const MAX_BLUR_OPACITY = 0.62;
const FULL_POWER_RPM = 2700;
const TAU = 2 * Math.PI;

const discGeometry = new THREE.CircleGeometry(1, 64);
const zAxis = new THREE.Vector3(0, 0, 1);
const axisQuaternions = {
  x: new THREE.Quaternion().setFromUnitVectors(zAxis, new THREE.Vector3(1, 0, 0)),
  y: new THREE.Quaternion().setFromUnitVectors(zAxis, new THREE.Vector3(0, 1, 0)),
  z: new THREE.Quaternion(),
};
let blurTexture;

function blurCanvasTexture() {
  if (blurTexture !== undefined) return blurTexture;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const center = 128;
  const inner = 24;
  const outer = 124;
  const gradient = ctx.createRadialGradient(center, center, inner, center, center, outer);
  gradient.addColorStop(0, 'rgba(255,255,255,0)');
  gradient.addColorStop(0.2, 'rgba(255,255,255,0.22)');
  gradient.addColorStop(0.55, 'rgba(255,255,255,0.55)');
  gradient.addColorStop(0.88, 'rgba(255,255,255,0.32)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(center, center, outer, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 64; i++) {
    const angle = i / 64 * Math.PI * 2 + Math.sin(i * 12.9898) * 0.35;
    const start = inner + (i % 5) * 4;
    const end = outer - (i % 7) * 3;
    ctx.strokeStyle = `rgba(255,255,255,${0.04 + (i % 4) * 0.02})`;
    ctx.lineWidth = 1 + (i % 3);
    ctx.beginPath();
    ctx.moveTo(center + Math.cos(angle) * start, center + Math.sin(angle) * start);
    ctx.lineTo(center + Math.cos(angle + 0.12) * end, center + Math.sin(angle + 0.12) * end);
    ctx.stroke();
  }

  blurTexture = new THREE.CanvasTexture(canvas);
  blurTexture.colorSpace = THREE.SRGBColorSpace;
  return blurTexture;
}

const planeRadius = (point, axis) => axis === 'x' ? Math.hypot(point.y, point.z)
  : axis === 'y' ? Math.hypot(point.x, point.z)
    : Math.hypot(point.x, point.y);

function meshPlaneRadius(mesh, node, axis) {
  const positions = mesh.geometry?.getAttribute('position');
  if (!positions) return 0;
  const inverse = new THREE.Matrix4().copy(node.matrixWorld).invert();
  const point = new THREE.Vector3();
  let radius = 0;
  for (let i = 0; i < positions.count; i++) {
    point.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(inverse);
    radius = Math.max(radius, planeRadius(point, axis));
  }
  return radius;
}

export function propellerRadius(node, axis) {
  node.updateWorldMatrix(true, true);
  const inverse = new THREE.Matrix4().copy(node.matrixWorld).invert();
  const point = new THREE.Vector3();
  let radius = 0;
  node.traverse(mesh => {
    if (!mesh.isMesh) return;
    const positions = mesh.geometry?.getAttribute('position');
    if (!positions) return;
    for (let i = 0; i < positions.count; i++) {
      point.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(inverse);
      const distance = planeRadius(point, axis);
      if (distance > radius) radius = distance;
    }
  });
  return radius;
}

/**
 * Fade the actual blades out as the disc takes over. Materials are cloned so
 * other airframe meshes sharing them are never affected.
 */
function collectBladeMaterials(propNode, axis, propRadius) {
  const targets = [];
  propNode.traverse(mesh => {
    if (!mesh.isMesh || !mesh.material || mesh.userData.blurSourceMaterial) return;
    // Compact hub/spinner meshes stay opaque; only blades extending across
    // the disc radius are faded.
    if (meshPlaneRadius(mesh, propNode, axis) < propRadius * 0.35) return;
    const source = mesh.material;
    const clone = Array.isArray(source) ? source.map(material => material?.clone()) : source.clone();
    mesh.userData.blurSourceMaterial = source;
    mesh.material = clone;
    for (const material of Array.isArray(clone) ? clone : [clone]) {
      if (!material) continue;
      targets.push({
        mesh,
        material,
        baseOpacity: material.opacity,
        baseTransparent: material.transparent,
        baseDepthWrite: material.depthWrite,
      });
    }
  });
  return targets;
}

/**
 * Attach a blur disc beside the propeller. Each disc rotates its own texture
 * at a visible rate, independently of the full-speed blade animation.
 */
export function createPropBlurDisc(propNode, axis = 'z', referenceRadius) {
  if (!propNode?.parent) return null;
  const radius = propellerRadius(propNode, axis);
  if (!Number.isFinite(radius) || radius <= 0) return null;

  const map = blurCanvasTexture()?.clone() ?? null;
  map?.center.set(0.5, 0.5);
  const disc = new THREE.Mesh(discGeometry, new THREE.MeshBasicMaterial({
    map,
    color: 0xaeb6bf,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  }));
  disc.name = `${propNode.name || 'propeller'}_blur`;
  disc.position.copy(propNode.position);
  disc.quaternion.copy(propNode.quaternion).multiply(axisQuaternions[axis] ?? axisQuaternions.z);
  const scale = propNode.scale;
  if (axis === 'x') disc.scale.set(scale.z, scale.y, scale.x);
  else if (axis === 'y') disc.scale.set(scale.x, scale.z, scale.y);
  else disc.scale.copy(scale);
  disc.scale.multiplyScalar(radius);
  disc.renderOrder = 1;
  disc.castShadow = false;
  disc.receiveShadow = false;
  disc.visible = false;
  propNode.parent.add(disc);
  disc.userData.blurPropNode = propNode;
  disc.userData.blurBlades = collectBladeMaterials(propNode, axis, referenceRadius ?? radius);
  return disc;
}

/**
 * Cross-fade from real blades to the blur disc. At rest the blades render
 * exactly as authored; while fading they stop writing depth so they cannot
 * cut blade-shaped holes in the coplanar disc; once the disc is established
 * they are hidden outright so no strobing blade silhouette remains.
 */
export function updatePropBlur(disc, rpm, dt = 0) {
  if (!disc) return;
  const strength = THREE.MathUtils.smoothstep(rpm, BLUR_START_RPM, BLUR_FULL_RPM);
  const fading = strength > 0;
  disc.visible = fading;
  const power = THREE.MathUtils.smoothstep(rpm, BLUR_FULL_RPM, FULL_POWER_RPM);
  disc.material.opacity = strength * THREE.MathUtils.lerp(IDLE_BLUR_OPACITY, MAX_BLUR_OPACITY, power);
  const map = disc.material.map;
  if (map && fading) {
    // A slow moving pattern suggests rotation without frame-sampling the shaft RPM.
    const visualRevsPerSecond = THREE.MathUtils.lerp(0.45, 1.25, power);
    map.rotation = (map.rotation + TAU * visualRevsPerSecond * strength * dt) % TAU;
  }
  for (const target of disc.userData.blurBlades ?? []) {
    const { mesh, material } = target;
    mesh.visible = strength < 1;
    material.opacity = target.baseOpacity * (1 - strength);
    material.depthWrite = fading ? false : target.baseDepthWrite;
    const transparent = fading || target.baseTransparent;
    if (material.transparent !== transparent) {
      material.transparent = transparent;
      // three.js bakes `transparent` into the OPAQUE shader define.
      material.needsUpdate = true;
    }
  }
}

/** Show the propeller as a stopped, solid object (crash or teardown). */
export function clearPropBlur(disc) {
  updatePropBlur(disc, 0);
}

export function disposePropBlur(disc) {
  if (!disc) return;
  clearPropBlur(disc);
  const propNode = disc.userData.blurPropNode;
  propNode?.traverse(mesh => {
    if (mesh.isMesh && mesh.userData.blurSourceMaterial) {
      mesh.material = mesh.userData.blurSourceMaterial;
      delete mesh.userData.blurSourceMaterial;
    }
  });
  for (const target of disc.userData.blurBlades ?? []) target.material.dispose();
  disc.parent?.remove(disc);
  disc.material?.map?.dispose();
  disc.material?.dispose();
}
