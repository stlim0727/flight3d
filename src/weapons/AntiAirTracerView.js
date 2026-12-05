import * as THREE from 'three';
import { tracerDotTexture } from './CannonCombatView.js';

const CAPACITY = 2048;

export class AntiAirTracerView {
  constructor(scene) {
    this.positions = new Float32Array(CAPACITY * 3);
    const geometry = new THREE.BufferGeometry();
    const attribute = new THREE.BufferAttribute(this.positions, 3);
    attribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', attribute);
    geometry.setDrawRange(0, 0);
    this.geometry = geometry;
    this.material = new THREE.PointsMaterial({
      map: tracerDotTexture(),
      color: 0xffe2a0,
      size: 9,
      sizeAttenuation: false,
      transparent: true,
      opacity: 1,
      alphaTest: 0.01,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.name = 'AntiAirTracers';
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  sync(antiAirVessels = []) {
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
