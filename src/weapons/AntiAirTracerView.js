import * as THREE from 'three';
import { tracerDotTexture } from './CannonCombatView.js';

const CAPACITY = 2048;

export class AntiAirTracerView {
  constructor(scene, renderer = null) {
    this.renderer = renderer;
    this.positions = new Float32Array(CAPACITY * 3);
    const geometry = new THREE.BufferGeometry();
    const attribute = new THREE.BufferAttribute(this.positions, 3);
    attribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', attribute);
    geometry.setDrawRange(0, 0);
    this.geometry = geometry;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tracerMap: { value: tracerDotTexture() },
        tracerColor: { value: new THREE.Color(0xffcf87) },
        tracerOpacity: { value: 0.7 },
        nearScale: { value: 750 },
        minPixels: { value: 5 },
        maxPixels: { value: 12 },
        pixelRatio: { value: renderer?.getPixelRatio?.() ?? 1 },
      },
      vertexShader: `
        uniform float nearScale;
        uniform float minPixels;
        uniform float maxPixels;
        uniform float pixelRatio;
        void main() {
          vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewPosition;
          float distance = max(-viewPosition.z, 1.0);
          gl_PointSize = clamp(nearScale / distance, minPixels, maxPixels) * pixelRatio;
        }
      `,
      fragmentShader: `
        uniform sampler2D tracerMap;
        uniform vec3 tracerColor;
        uniform float tracerOpacity;
        void main() {
          vec4 texel = texture2D(tracerMap, gl_PointCoord);
          float alpha = texel.a * tracerOpacity;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(tracerColor * texel.rgb, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.name = 'AntiAirTracers';
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  sync(antiAirVessels = []) {
    if (this.renderer) this.material.uniforms.pixelRatio.value = this.renderer.getPixelRatio();
    let count = 0;
    for (const vessel of antiAirVessels ?? []) {
      for (const battery of vessel.antiAir ?? []) {
        for (const bullet of battery.gun?.bullets ?? []) {
          if (count >= CAPACITY) break;
          const offset = count * 3;
          this.positions[offset] = bullet.position.x;
          this.positions[offset + 1] = bullet.position.y;
          this.positions[offset + 2] = bullet.position.z;
          count += 1;
        }
      }
    }
    this.geometry.setDrawRange(0, count);
    if (count > 0) this.geometry.attributes.position.needsUpdate = true;
  }

  clear() {
    this.geometry.setDrawRange(0, 0);
  }

  dispose() {
    this.points.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
