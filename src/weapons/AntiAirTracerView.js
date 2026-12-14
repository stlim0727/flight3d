import * as THREE from 'three';

const CAPACITY = 2048;
export const AA_TRAIL_SECONDS = 0.045;

export class AntiAirTracerView {
  constructor(scene, renderer = null) {
    this.renderer = renderer;
    this.positions = new Float32Array(CAPACITY * 6);
    this.alphas = new Float32Array(CAPACITY * 2);
    for (let i = 0; i < CAPACITY; i++) {
      this.alphas[i * 2] = 0.08;
      this.alphas[i * 2 + 1] = 1.0;
    }
    const geometry = new THREE.BufferGeometry();
    const positionAttribute = new THREE.BufferAttribute(this.positions, 3);
    positionAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', positionAttribute);
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));
    geometry.setDrawRange(0, 0);
    this.geometry = geometry;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tracerColor: { value: new THREE.Color(0xffcf87) },
        tracerOpacity: { value: 0.78 },
      },
      vertexShader: `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        attribute float aAlpha;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewPosition;
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: `
        #include <logdepthbuf_pars_fragment>
        uniform vec3 tracerColor;
        uniform float tracerOpacity;
        varying float vAlpha;
        void main() {
          float alpha = vAlpha * tracerOpacity;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(tracerColor, alpha);
          #include <logdepthbuf_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.lines = new THREE.LineSegments(geometry, this.material);
    this.lines.name = 'AntiAirTracers';
    this.lines.frustumCulled = false;
    scene.add(this.lines);
  }

  sync(antiAirVessels = []) {
    let count = 0;
    for (const vessel of antiAirVessels ?? []) {
      for (const battery of vessel.antiAir ?? []) {
        for (const bullet of battery.gun?.bullets ?? []) {
          if (count >= CAPACITY) break;
          const px = bullet.position.x;
          const py = bullet.position.y;
          const pz = bullet.position.z;
          const vx = bullet.velocity?.x ?? 0;
          const vy = bullet.velocity?.y ?? 0;
          const vz = bullet.velocity?.z ?? 0;
          const offset = count * 6;
          this.positions[offset] = px - vx * AA_TRAIL_SECONDS;
          this.positions[offset + 1] = py - vy * AA_TRAIL_SECONDS;
          this.positions[offset + 2] = pz - vz * AA_TRAIL_SECONDS;
          this.positions[offset + 3] = px;
          this.positions[offset + 4] = py;
          this.positions[offset + 5] = pz;
          count += 1;
        }
      }
    }
    this.geometry.setDrawRange(0, count * 2);
    if (count > 0) {
      this.geometry.attributes.position.needsUpdate = true;
    }
  }

  clear() {
    this.geometry.setDrawRange(0, 0);
  }

  dispose() {
    this.lines.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
