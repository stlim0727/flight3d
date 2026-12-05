import * as THREE from 'three';
import { tracerDotTexture } from './CannonCombatView.js';

const CAPACITY = 2048;
export const AA_TRAIL_SECONDS = 0.04;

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
        tracerOpacity: { value: 0.85 },
        nearScale: { value: 750 },
        minPixels: { value: 5 },
        maxPixels: { value: 12 },
        pixelRatio: { value: renderer?.getPixelRatio?.() ?? 1 },
      },
      vertexShader: `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        uniform float nearScale;
        uniform float minPixels;
        uniform float maxPixels;
        uniform float pixelRatio;
        void main() {
          vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewPosition;
          #include <logdepthbuf_vertex>
          float distance = max(-viewPosition.z, 1.0);
          gl_PointSize = clamp(nearScale / distance, minPixels, maxPixels) * pixelRatio;
        }
      `,
      fragmentShader: `
        #include <logdepthbuf_pars_fragment>
        uniform sampler2D tracerMap;
        uniform vec3 tracerColor;
        uniform float tracerOpacity;
        void main() {
          vec4 texel = texture2D(tracerMap, gl_PointCoord);
          float alpha = texel.a * tracerOpacity;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(tracerColor * texel.rgb, alpha);
          #include <logdepthbuf_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.name = 'AntiAirTracers';
    this.points.frustumCulled = false;
    scene.add(this.points);

    this.trailPositions = new Float32Array(CAPACITY * 6);
    this.trailFades = new Float32Array(CAPACITY * 2);
    const trailGeometry = new THREE.BufferGeometry();
    const trailPositionAttribute = new THREE.BufferAttribute(this.trailPositions, 3);
    trailPositionAttribute.setUsage(THREE.DynamicDrawUsage);
    const trailFadeAttribute = new THREE.BufferAttribute(this.trailFades, 1);
    trailFadeAttribute.setUsage(THREE.DynamicDrawUsage);
    trailGeometry.setAttribute('position', trailPositionAttribute);
    trailGeometry.setAttribute('fade', trailFadeAttribute);
    trailGeometry.setDrawRange(0, 0);
    this.trailGeometry = trailGeometry;
    this.trailMaterial = new THREE.ShaderMaterial({
      uniforms: {
        streakColor: { value: new THREE.Color(0xffa845) },
        streakOpacity: { value: 0.5 },
      },
      vertexShader: `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        attribute float fade;
        varying float vFade;
        void main() {
          vFade = fade;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: `
        #include <logdepthbuf_pars_fragment>
        uniform vec3 streakColor;
        uniform float streakOpacity;
        varying float vFade;
        void main() {
          gl_FragColor = vec4(streakColor, streakOpacity * vFade);
          #include <logdepthbuf_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.streaks = new THREE.LineSegments(trailGeometry, this.trailMaterial);
    this.streaks.name = 'AntiAirTracerStreaks';
    this.streaks.frustumCulled = false;
    scene.add(this.streaks);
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
          const trailOffset = count * 6;
          const velocity = bullet.velocity;
          this.trailPositions[trailOffset] = bullet.position.x - (velocity?.x ?? 0) * AA_TRAIL_SECONDS;
          this.trailPositions[trailOffset + 1] = bullet.position.y - (velocity?.y ?? 0) * AA_TRAIL_SECONDS;
          this.trailPositions[trailOffset + 2] = bullet.position.z - (velocity?.z ?? 0) * AA_TRAIL_SECONDS;
          this.trailPositions[trailOffset + 3] = bullet.position.x;
          this.trailPositions[trailOffset + 4] = bullet.position.y;
          this.trailPositions[trailOffset + 5] = bullet.position.z;
          const fadeOffset = count * 2;
          this.trailFades[fadeOffset] = 0.15;
          this.trailFades[fadeOffset + 1] = 1;
          count += 1;
        }
      }
    }
    this.geometry.setDrawRange(0, count);
    if (count > 0) this.geometry.attributes.position.needsUpdate = true;
    this.trailGeometry.setDrawRange(0, count * 2);
    if (count > 0) {
      this.trailGeometry.attributes.position.needsUpdate = true;
      this.trailGeometry.attributes.fade.needsUpdate = true;
    }
  }

  clear() {
    this.geometry.setDrawRange(0, 0);
    this.trailGeometry.setDrawRange(0, 0);
  }

  dispose() {
    this.points.removeFromParent();
    this.streaks.removeFromParent();
    this.geometry.dispose();
    this.trailGeometry.dispose();
    this.material.dispose();
    this.trailMaterial.dispose();
  }
}
