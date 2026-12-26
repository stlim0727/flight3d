import * as THREE from 'three';

const logDepthOffsetMaterials = new WeakSet();

/**
 * Apply an explicit logarithmic depth bias (2.5 cm per unit along the view ray)
 * alongside hardware polygonOffset so coplanar surfaces stay separated when
 * Three.js writes gl_FragDepth under logarithmicDepthBuffer.
 *
 * Uses uniforms so materials with different bias tiers share a single WebGL program
 * instead of compiling one shader variant per `units` value.
 */
export function applyLogDepthOffset(material, units = -(material?.polygonOffsetFactor || -1)) {
  if (!material || !Number.isFinite(units) || units === 0) return material;
  material.userData = material.userData || {};
  material.userData.logDepthOffsetUnits = units;
  if (!material.polygonOffset) {
    material.polygonOffset = true;
    material.polygonOffsetFactor = -units;
    material.polygonOffsetUnits = -units;
  }
  const offset = Number((0.025 * units).toFixed(4));
  const scale = Number((1 - 0.0005 * units).toFixed(6));
  if (logDepthOffsetMaterials.has(material) && material.userData.logDepthOffsetUniforms) {
    material.userData.logDepthOffsetUniforms.uLogDepthScale.value = scale;
    material.userData.logDepthOffsetUniforms.uLogDepthOffset.value = offset;
    return material;
  }
  logDepthOffsetMaterials.add(material);
  const uniforms = {
    uLogDepthScale: { value: scale },
    uLogDepthOffset: { value: offset },
  };
  material.userData.logDepthOffsetUniforms = uniforms;
  const previousCompile = material.onBeforeCompile;
  const previousKey = typeof material.customProgramCacheKey !== 'function'
    ? null
    : material.customProgramCacheKey === THREE.Material.prototype.customProgramCacheKey
      ? (previousCompile === THREE.Material.prototype.onBeforeCompile ? null : () => String(previousCompile))
      : material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = function (shader, renderer) {
    if (typeof previousCompile === 'function') {
      previousCompile.call(this, shader, renderer);
    }
    if (!shader?.fragmentShader?.includes('#include <logdepthbuf_fragment>')) return;
    if (!shader.uniforms) shader.uniforms = {};
    shader.uniforms.uLogDepthScale = uniforms.uLogDepthScale;
    shader.uniforms.uLogDepthOffset = uniforms.uLogDepthOffset;
    if (!shader.fragmentShader.includes('uniform float uLogDepthScale;')) {
      shader.fragmentShader = 'uniform float uLogDepthScale;\nuniform float uLogDepthOffset;\n' + shader.fragmentShader;
    }
    // Native polygon offset alone is not a dependable separation when the
    // fragment shader writes logarithmic depth. Bias the same depth encoding
    // explicitly along the view ray with both near-field and distance-invariant terms.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <logdepthbuf_fragment>',
      `#include <logdepthbuf_fragment>
      #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
        if (vIsPerspective != 0.0) {
          gl_FragDepth = log2(max(1.0, vFragDepth * uLogDepthScale - uLogDepthOffset)) * logDepthBufFC * 0.5;
        }
      #endif`
    );
  };
  const suffix = 'log-depth-offset-v2';
  material.customProgramCacheKey = function () {
    const baseKey = previousKey ? previousKey() : '';
    return baseKey ? `${baseKey}:${suffix}` : suffix;
  };
  return material;
}

/** Painted overlays keep their real position for lighting and shadow lookup. */
export function createRunwayMarkingMaterial(parameters = {}) {
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.8,
    metalness: 0.1,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    depthWrite: false,
    ...parameters
  });
  const units = -(material.polygonOffsetFactor || -2);
  applyLogDepthOffset(material, units);
  material.customProgramCacheKey = () => 'runway-marking-depth-v1';
  return material;
}
