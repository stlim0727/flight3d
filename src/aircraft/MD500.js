import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { applyFlatShading } from '../config/renderQuality.js';
import { MD500_SPECS } from '../physics/HelicopterPhysics.js';

/**
 * MD 500 light utility helicopter visual model.
 * Loads public/models/md500.glb (preprocessed with MainRotor and TailRotor
 * pivot nodes, rotated to Flight3d's +X starboard / +Y up / -Z forward frame).
 */
export class MD500 {
  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'MD500';
    this.gltfGroup = new THREE.Group();
    this.gltfGroup.name = 'MD500_gltf';
    this.group.add(this.gltfGroup);

    this.mainRotor = null;
    this.tailRotor = null;
    this.gltfModel = null;
    this.glassMeshes = [];
    this.interiorClutterMeshes = [];
    this.isCrashed = false;
    this.isCockpit = false;
    this.lightsOn = true;
    this.flatShading = false;
    this.rotorDebris = [];
    this.debrisGroup = new THREE.Group();
    this.debrisGroup.name = 'MD500_rotorDebris';
    this.group.add(this.debrisGroup);

    // Fallback rotor phase if updated without HelicopterPhysics telemetry
    this.fallbackMainAngle = 0;
    this.fallbackTailAngle = 0;

    // Subtle navigation / anti-collision lights
    this.lightsGroup = new THREE.Group();
    this.lightsGroup.name = 'MD500_lights';
    const beaconGeo = new THREE.SphereGeometry(0.06, 8, 8);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff2222 });
    const tailBeacon = new THREE.Mesh(beaconGeo, beaconMat);
    tailBeacon.position.set(0, 1.32, 4.78);
    this.lightsGroup.add(tailBeacon);
    this.group.add(this.lightsGroup);

    this.ready = this.loadModel();
  }

  async loadModel() {
    const loader = new GLTFLoader();
    const url = `${import.meta.env?.BASE_URL ?? '/'}models/md500.glb`;
    const gltf = await loader.loadAsync(url);
    const model = gltf.scene;
    model.name = 'MD500_model';

    model.traverse((child) => {
      if (child.name === 'MainRotor') this.mainRotor = child;
      if (child.name === 'TailRotor') this.tailRotor = child;
      if (child.isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        const isGlass = mats.some((m) => m && m.transparent && m.opacity < 0.5);
        if (isGlass) {
          for (const m of mats) {
            if (!m || m.userData?.md500Saved) continue;
            m.userData = {
              ...m.userData,
              md500Saved: {
                color: m.color ? m.color.clone() : null,
                opacity: m.opacity,
                depthWrite: m.depthWrite,
                envMapIntensity: m.envMapIntensity,
                side: m.side,
              },
            };
          }
          this.glassMeshes.push(child);
        }
        // Opaque decimated interior meshes that surround/clip the pilot eye point
        if (/^Object_(12|13|14|15)$/.test(child.name)) {
          this.interiorClutterMeshes.push(child);
        }
      }
    });

    this.gltfModel = model;
    this.gltfGroup.add(model);
    if (this.flatShading) {
      applyFlatShading(this.group, true);
    }
    if (this.isCockpit) {
      this.applyCockpitVisibility(true);
    }
    return this;
  }

  applyCockpitVisibility(isCockpit) {
    for (const mesh of this.glassMeshes) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        const saved = m?.userData?.md500Saved;
        if (!saved) continue;
        if (isCockpit) {
          // Replace Sketchfab's dark double-sided tint with near-clear single-pass glass
          if (m.color) m.color.setHex(0xf4f7fa);
          m.opacity = 0.03;
          m.depthWrite = false;
          m.envMapIntensity = 0.25;
          m.side = THREE.FrontSide;
        } else {
          if (saved.color && m.color) m.color.copy(saved.color);
          m.opacity = saved.opacity;
          m.depthWrite = saved.depthWrite;
          m.envMapIntensity = saved.envMapIntensity;
          m.side = saved.side;
        }
        m.needsUpdate = true;
      }
      if (isCockpit) mesh.castShadow = false;
      else mesh.castShadow = true;
    }
    for (const mesh of this.interiorClutterMeshes) {
      mesh.visible = !isCockpit;
    }
  }

  /**
   * Update visual rotor angles continuously from HelicopterPhysics state.
   * Main rotor spins CCW viewed from above (+Y rotation in right-handed frame).
   * Tail rotor spins around local X axis.
   */
  update(dt, state = {}) {
    if (this.isCrashed) {
      this.updateRotorDebris(dt);
      return;
    }
    if (typeof state.mainRotorAngle === 'number') {
      if (this.mainRotor) this.mainRotor.rotation.y = state.mainRotorAngle;
    } else if (this.mainRotor) {
      const omega = (MD500_SPECS.rotorNominalRpm * 2 * Math.PI) / 60;
      this.fallbackMainAngle = (this.fallbackMainAngle + omega * dt) % (Math.PI * 2);
      this.mainRotor.rotation.y = this.fallbackMainAngle;
    }

    if (typeof state.tailRotorAngle === 'number') {
      if (this.tailRotor) this.tailRotor.rotation.x = state.tailRotorAngle;
    } else if (this.tailRotor) {
      const omega = (MD500_SPECS.tailRotorNominalRpm * 2 * Math.PI) / 60;
      this.fallbackTailAngle = (this.fallbackTailAngle + omega * dt) % (Math.PI * 2);
      this.tailRotor.rotation.x = this.fallbackTailAngle;
    }
  }

  setCockpitMode(isCockpit) {
    this.isCockpit = Boolean(isCockpit);
    this.applyCockpitVisibility(this.isCockpit);
  }

  setLights(on) {
    this.lightsOn = Boolean(on);
    this.lightsGroup.visible = this.lightsOn && !this.isCrashed;
  }

  updateRotorDebris(dt) {
    if (!this.rotorDebris.length || dt <= 0) return;
    const g = 9.80665;
    for (const piece of this.rotorDebris) {
      piece.vy -= g * dt;
      piece.mesh.position.x += piece.vx * dt;
      piece.mesh.position.y += piece.vy * dt;
      piece.mesh.position.z += piece.vz * dt;
      piece.mesh.rotation.x += piece.rx * dt;
      piece.mesh.rotation.y += piece.ry * dt;
      piece.mesh.rotation.z += piece.rz * dt;
      // Floor bounce relative to local skid ground plane (y = -1.378)
      const floorY = MD500_SPECS.skidBottomY + 0.06;
      if (piece.mesh.position.y < floorY) {
        piece.mesh.position.y = floorY;
        piece.vy = Math.abs(piece.vy) * 0.28;
        piece.vx *= 0.72;
        piece.vz *= 0.72;
        piece.rx *= 0.75;
        piece.ry *= 0.75;
        piece.rz *= 0.75;
      }
    }
  }

  triggerCrashVisuals(impact = {}) {
    if (this.isCrashed) return;
    this.isCrashed = true;
    this.lightsGroup.visible = false;

    // Shatter main & tail rotors and fling 5 broken blades tangentially by centrifugal force
    if (this.mainRotor) this.mainRotor.visible = false;
    if (this.tailRotor) this.tailRotor.visible = false;

    const baseAngle = typeof impact.mainRotorAngle === 'number'
      ? impact.mainRotorAngle
      : this.fallbackMainAngle;
    const rpmFrac = Math.max(0.2, Math.min(1.2, (impact.rotorRpmPct ?? 100) / 100));
    const releaseSpeed = 20 * rpmFrac; // Tangential fling speed (m/s)
    const blades = MD500_SPECS.rotorBlades ?? 5;
    const bladeGeo = new THREE.BoxGeometry(MD500_SPECS.rotorRadiusM * 0.72, 0.035, 0.17);
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x1f242b, roughness: 0.55, metalness: 0.35 });

    for (let i = 0; i < blades; i++) {
      const theta = baseAngle + (i * Math.PI * 2) / blades;
      const mesh = new THREE.Mesh(bladeGeo, bladeMat);
      mesh.castShadow = true;
      const rMid = MD500_SPECS.rotorRadiusM * 0.45;
      mesh.position.set(
        Math.cos(theta) * rMid,
        MD500_SPECS.rotorMastHeightM,
        -Math.sin(theta) * rMid,
      );
      mesh.rotation.y = theta;
      this.debrisGroup.add(mesh);

      // CCW rotation from above (+Y): tangent vector is (-sin(theta), 0, -cos(theta))
      const spread = 0.85 + (i % 3) * 0.18;
      this.rotorDebris.push({
        mesh,
        vx: -Math.sin(theta) * releaseSpeed * spread + Math.cos(theta) * 4.5,
        vy: 3.5 + (i % 2) * 2.4,
        vz: -Math.cos(theta) * releaseSpeed * spread - Math.sin(theta) * 4.5,
        rx: (i % 2 === 0 ? 1 : -1) * (5.5 + i * 0.9),
        ry: 9.0 + i * 1.4,
        rz: (i % 2 === 0 ? -1 : 1) * (4.2 + i * 0.7),
      });
    }
  }

  resetCrashVisuals() {
    this.isCrashed = false;
    this.lightsGroup.visible = this.lightsOn;
    if (this.mainRotor) this.mainRotor.visible = true;
    if (this.tailRotor) this.tailRotor.visible = true;
    for (const piece of this.rotorDebris) {
      this.debrisGroup.remove(piece.mesh);
    }
    if (this.rotorDebris.length) {
      const disposed = new Set();
      for (const piece of this.rotorDebris) {
        const geo = piece.mesh?.geometry;
        if (geo && !disposed.has(geo)) { geo.dispose?.(); disposed.add(geo); }
        const mat = piece.mesh?.material;
        if (mat && !disposed.has(mat)) { mat.dispose?.(); disposed.add(mat); }
      }
    }
    this.rotorDebris = [];
  }

  setFlatShading(flatShading) {
    this.flatShading = Boolean(flatShading);
    applyFlatShading(this.group, this.flatShading);
  }
}
