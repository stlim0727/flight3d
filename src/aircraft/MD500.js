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
    this.isCrashed = false;
    this.isCockpit = false;
    this.lightsOn = true;
    this.flatShading = false;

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
      }
    });

    this.gltfModel = model;
    this.gltfGroup.add(model);
    if (this.flatShading) {
      applyFlatShading(this.group, true);
    }
    return this;
  }

  /**
   * Update visual rotor angles continuously from HelicopterPhysics state.
   * Main rotor spins CCW viewed from above (+Y rotation in right-handed frame).
   * Tail rotor spins around local X axis.
   */
  update(dt, state = {}) {
    if (this.isCrashed) return;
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
  }

  setLights(on) {
    this.lightsOn = Boolean(on);
    this.lightsGroup.visible = this.lightsOn && !this.isCrashed;
  }

  triggerCrashVisuals() {
    this.isCrashed = true;
    this.lightsGroup.visible = false;
  }

  resetCrashVisuals() {
    this.isCrashed = false;
    this.lightsGroup.visible = this.lightsOn;
  }

  setFlatShading(flatShading) {
    this.flatShading = Boolean(flatShading);
    applyFlatShading(this.group, this.flatShading);
  }
}
