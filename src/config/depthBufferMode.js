/**
 * Runtime switch of three's logarithmic depth buffer (#1503 follow-up).
 *
 * `logarithmicDepthBuffer` is not a WebGL context attribute: three only reads
 * `renderer.capabilities.logarithmicDepthBuffer` when it builds a program and
 * turns it into the USE_LOGARITHMIC_DEPTH_BUFFER define. Flipping the flag and
 * marking every material dirty therefore applies it without a reload.
 */
export function applyLogarithmicDepthBuffer({ renderer, scene, cameraSystem }, enabled) {
  const capabilities = renderer?.capabilities;
  const next = Boolean(enabled);
  if (!capabilities || Boolean(capabilities.logarithmicDepthBuffer) === next) return false;
  capabilities.logarithmicDepthBuffer = next;
  if (cameraSystem) {
    cameraSystem.logarithmicDepthBuffer = next;
    const camera = cameraSystem.camera;
    // Cockpit near plane: 0.08 m only has the precision with the log buffer.
    if (camera && camera.near < 0.25) {
      camera.near = next ? 0.08 : 0.20;
      camera.updateProjectionMatrix?.();
    }
  }
  const seen = new Set();
  scene?.traverse?.(object => {
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material || seen.has(material)) continue;
      seen.add(material);
      material.needsUpdate = true;
    }
  });
  return true;
}
