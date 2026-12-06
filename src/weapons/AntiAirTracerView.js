import * as THREE from 'three';

const CAPACITY = 2048;
export const AA_TRAIL_SECONDS = 0.035;

export class AntiAirTracerView {
  constructor(scene, renderer = null) {
    this.renderer = renderer;
    this.positions = new Float32Array(CAPACITY * 3);
    this.velocities = new Float32Array(CAPACITY * 3);
    const geometry = new THREE.BufferGeometry();
    const positionAttribute = new THREE.BufferAttribute(this.positions, 3);
    positionAttribute.setUsage(THREE.DynamicDrawUsage);
    const velocityAttribute = new THREE.BufferAttribute(this.velocities, 3);
    velocityAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', positionAttribute);
    geometry.setAttribute('velocity', velocityAttribute);
    geometry.setDrawRange(0, 0);
    this.geometry = geometry;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tracerColor: { value: new THREE.Color(0xffcf87) },
        tracerOpacity: { value: 0.58 },
        nearScale: { value: 2000 },
        minPixels: { value: 2 },
        maxPixels: { value: 18 },
        widthMin: { value: 1 },
        widthMax: { value: 2.5 },
        trailSeconds: { value: AA_TRAIL_SECONDS },
        pixelRatio: { value: renderer?.getPixelRatio?.() ?? 1 },
        resolution: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        uniform float nearScale;
        uniform float minPixels;
        uniform float maxPixels;
        uniform float widthMin;
        uniform float widthMax;
        uniform float trailSeconds;
        uniform float pixelRatio;
        uniform vec2 resolution;
        attribute vec3 velocity;
        varying vec2 vAxis;
        varying float vHalfLength;
        varying float vRadius;
        void main() {
          vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewPosition;
          #include <logdepthbuf_vertex>
          float distance = max(-viewPosition.z, 1.0);
          float widthPx = clamp(nearScale / distance, widthMin, widthMax) * pixelRatio;
          vec4 tailView = modelViewMatrix * vec4(position - velocity * trailSeconds, 1.0);
          vec4 tailClip = projectionMatrix * tailView;
          vec2 headNdc = gl_Position.xy / max(gl_Position.w, 0.0001);
          vec2 tailNdc = tailClip.xy / max(tailClip.w, 0.0001);
          vec2 deltaPx = (headNdc - tailNdc) * resolution * 0.5;
          float projectedLength = length(deltaPx);
          float lengthPx = clamp(projectedLength, widthPx, maxPixels * pixelRatio - widthPx);
          gl_PointSize = clamp(lengthPx + widthPx, minPixels * pixelRatio, maxPixels * pixelRatio);
          vAxis = projectedLength > 0.001
            ? normalize(vec2(deltaPx.x, -deltaPx.y))
            : vec2(1.0, 0.0);
          vHalfLength = lengthPx / gl_PointSize;
          vRadius = widthPx / gl_PointSize;
        }
      `,
      fragmentShader: `
        #include <logdepthbuf_pars_fragment>
        uniform vec3 tracerColor;
        uniform float tracerOpacity;
        varying vec2 vAxis;
        varying float vHalfLength;
        varying float vRadius;
        void main() {
          vec2 centered = gl_PointCoord * 2.0 - 1.0;
          vec2 axis = normalize(vAxis);
          float along = dot(centered, axis);
          float across = dot(centered, vec2(-axis.y, axis.x));
          float head = smoothstep(-vHalfLength, vHalfLength, along);
          float taper = mix(0.28, 1.0, head);
          float radial = length(vec2(
            along / max(vHalfLength, 0.001),
            across / max(vRadius * taper, 0.001)
          ));
          float alpha = 1.0 - smoothstep(0.78, 1.0, radial);
          alpha *= tracerOpacity * mix(0.14, 1.0, head);
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(tracerColor, alpha);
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
  }

  sync(antiAirVessels = []) {
    if (this.renderer) {
      this.material.uniforms.pixelRatio.value = this.renderer.getPixelRatio();
      this.renderer.getDrawingBufferSize(this.material.uniforms.resolution.value);
    }
    let count = 0;
    for (const vessel of antiAirVessels ?? []) {
      for (const battery of vessel.antiAir ?? []) {
        for (const bullet of battery.gun?.bullets ?? []) {
          if (count >= CAPACITY) break;
          const offset = count * 3;
          this.positions[offset] = bullet.position.x;
          this.positions[offset + 1] = bullet.position.y;
          this.positions[offset + 2] = bullet.position.z;
          this.velocities[offset] = bullet.velocity?.x ?? 0;
          this.velocities[offset + 1] = bullet.velocity?.y ?? 0;
          this.velocities[offset + 2] = bullet.velocity?.z ?? 0;
          count += 1;
        }
      }
    }
    this.geometry.setDrawRange(0, count);
    if (count > 0) {
      this.geometry.attributes.position.needsUpdate = true;
      this.geometry.attributes.velocity.needsUpdate = true;
    }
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
