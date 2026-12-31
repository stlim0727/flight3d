import * as THREE from 'three';
import { MD500_SPECS } from '../physics/HelicopterPhysics.js';

const NOOP_FLAT_SHADING = () => {};

/**
 * MD 500 light utility helicopter visual model.
 * Loads public/models/md500.glb (preprocessed with MainRotor and TailRotor
 * pivot nodes, rotated to Flight3d's +X starboard / +Y up / -Z forward frame).
 */
export class MD500 {
  /**
   * @param {object} [options]
   * @param {string} [options.modelUrl] - Custom GLB URL (defaults to `${BASE_URL}models/md500.glb`)
   * @param {{ loadAsync: (url: string) => Promise<any> }} [options.loader] - Custom glTF loader
   * @param {any} [options.gltf] - Pre-loaded glTF result (skips `loadModel()`)
   * @param {(group: THREE.Object3D, enabled: boolean) => void} [options.applyFlatShading] - Flat shading hook
   * @param {object} [options.specs] - Helicopter spec object (defaults to `MD500_SPECS`)
   */
  constructor({
    modelUrl = null,
    loader = null,
    gltf = null,
    applyFlatShading = NOOP_FLAT_SHADING,
    specs = MD500_SPECS,
  } = {}) {
    this.modelUrl = modelUrl;
    this._loader = loader;
    this._applyFlatShading = typeof applyFlatShading === 'function' ? applyFlatShading : NOOP_FLAT_SHADING;
    this.specs = specs;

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
    this.tailRotorDamaged = false;
    this.isCockpit = false;
    this.lightsOn = true;
    this.flatShading = false;
    this.weaponsArmed = true;
    this.minigunBarrels = [];
    this.minigunAngle = 0;
    this.rocketPods = [];
    this.rotorDebris = [];
    this.debrisGroup = new THREE.Group();
    this.debrisGroup.name = 'MD500_rotorDebris';
    this.group.add(this.debrisGroup);

    // Fallback rotor phase if updated without HelicopterPhysics telemetry
    this.fallbackMainAngle = 0;
    this.fallbackTailAngle = 0;

    // Standard MD 500 Defender / AH-6 weapon plank: twin M134 Miniguns + twin M260 7-tube Hydra 70 pods
    this.weaponsGroup = this._buildWeaponsGroup();
    this.weaponsGroup.visible = this.weaponsArmed;
    this.group.add(this.weaponsGroup);

    // Subtle navigation / anti-collision lights
    this.lightsGroup = new THREE.Group();
    this.lightsGroup.name = 'MD500_lights';
    const beaconGeo = new THREE.SphereGeometry(0.06, 8, 8);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff2222 });
    const tailBeacon = new THREE.Mesh(beaconGeo, beaconMat);
    tailBeacon.position.set(0, 1.32, 4.78);
    this.lightsGroup.add(tailBeacon);
    this.group.add(this.lightsGroup);

    this.ready = gltf ? Promise.resolve(this.attachModel(gltf)) : this.loadModel();
  }

  _buildWeaponsGroup() {
    const group = new THREE.Group();
    group.name = 'MD500_weapons';

    const oliveMat = new THREE.MeshStandardMaterial({ color: 0x3b4437, roughness: 0.65, metalness: 0.35 });
    const gunMetalMat = new THREE.MeshStandardMaterial({ color: 0x22262b, roughness: 0.42, metalness: 0.72 });
    const tubeMat = new THREE.MeshBasicMaterial({ color: 0x111316 });

    // Lateral weapon plank beam across rear cabin above skids
    const plank = new THREE.Mesh(new THREE.BoxGeometry(3.26, 0.08, 0.24), oliveMat);
    plank.position.set(0, -0.52, -0.45);
    plank.castShadow = true;
    group.add(plank);

    // Two vertical hanger brackets connecting plank to lower cabin sill
    for (const side of [-1, 1]) {
      const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.14, 0.18), gunMetalMat);
      bracket.position.set(side * 0.76, -0.45, -0.45);
      bracket.castShadow = true;
      group.add(bracket);
    }

    // Inner stations (x = ±1.05 m): twin M134 7.62mm 6-barrel Minigun pods
    for (const side of [-1, 1]) {
      const pod = new THREE.Group();
      pod.name = side < 0 ? 'MD500_M134_L' : 'MD500_M134_R';
      pod.position.set(side * 1.05, -0.62, -0.48);

      const housing = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.62), gunMetalMat);
      housing.castShadow = true;
      pod.add(housing);

      const ammoBox = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.20, 0.34), oliveMat);
      ammoBox.position.set(-side * 0.14, 0.02, 0.08);
      ammoBox.castShadow = true;
      pod.add(ammoBox);

      const barrelCluster = new THREE.Group();
      barrelCluster.name = 'BarrelCluster';
      barrelCluster.position.set(0, 0, -0.50);
      const barrelGeo = new THREE.CylinderGeometry(0.011, 0.011, 0.54, 6);
      barrelGeo.rotateX(Math.PI * 0.5);
      for (let b = 0; b < 6; b++) {
        const theta = (b * Math.PI * 2) / 6;
        const barrel = new THREE.Mesh(barrelGeo, gunMetalMat);
        barrel.position.set(Math.cos(theta) * 0.036, Math.sin(theta) * 0.036, 0);
        barrelCluster.add(barrel);
      }
      const clampRing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.052, 0.052, 0.03, 12).rotateX(Math.PI * 0.5),
        gunMetalMat,
      );
      clampRing.position.set(0, 0, -0.22);
      barrelCluster.add(clampRing);
      pod.add(barrelCluster);
      this.minigunBarrels.push(barrelCluster);
      group.add(pod);
    }

    // Outer stations (x = ±1.48 m): twin M260 7-tube Hydra 70 rocket pods
    const podGeo = new THREE.CylinderGeometry(0.13, 0.13, 1.18, 12);
    podGeo.rotateX(Math.PI * 0.5);
    const tubeGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.03, 8);
    tubeGeo.rotateX(Math.PI * 0.5);

    for (const side of [-1, 1]) {
      const pod = new THREE.Group();
      pod.name = side < 0 ? 'MD500_M260_L' : 'MD500_M260_R';
      pod.position.set(side * 1.48, -0.62, -0.46);

      const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.11, 0.24), oliveMat);
      pylon.position.set(0, 0.11, 0.02);
      pod.add(pylon);

      const shell = new THREE.Mesh(podGeo, oliveMat);
      shell.castShadow = true;
      pod.add(shell);

      // 7 launch tubes: 1 center + 6 outer ring
      const centerTube = new THREE.Mesh(tubeGeo, tubeMat);
      centerTube.position.set(0, 0, -0.59);
      pod.add(centerTube);
      for (let i = 0; i < 6; i++) {
        const theta = (i * Math.PI * 2) / 6;
        const tube = new THREE.Mesh(tubeGeo, tubeMat);
        tube.position.set(Math.cos(theta) * 0.072, Math.sin(theta) * 0.072, -0.59);
        pod.add(tube);
      }
      this.rocketPods.push(pod);
      group.add(pod);
    }

    return group;
  }

  setWeaponsArmed(armed) {
    this.weaponsArmed = Boolean(armed);
    if (this.weaponsGroup) {
      this.weaponsGroup.visible = this.weaponsArmed && !this.isCrashed;
    }
  }

  attachModel(gltf) {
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
      this._applyFlatShading(this.group, true);
    }
    if (this.isCockpit) {
      this.applyCockpitVisibility(true);
    }
    return this;
  }

  async loadModel() {
    let loader = this._loader;
    if (!loader) {
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
      loader = new GLTFLoader();
    }
    const url = this.modelUrl ?? `${import.meta.env?.BASE_URL ?? '/'}models/md500.glb`;
    const gltf = await loader.loadAsync(url);
    return this.attachModel(gltf);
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
      const omega = (this.specs.rotorNominalRpm * 2 * Math.PI) / 60;
      this.fallbackMainAngle = (this.fallbackMainAngle + omega * dt) % (Math.PI * 2);
      this.mainRotor.rotation.y = this.fallbackMainAngle;
    }

    if (state.tailRotorFailed && !this.tailRotorDamaged) {
      this.triggerTailRotorDamage();
    }

    if (typeof state.tailRotorAngle === 'number') {
      if (this.tailRotor) this.tailRotor.rotation.x = state.tailRotorAngle;
    } else if (this.tailRotor) {
      const omega = (this.specs.tailRotorNominalRpm * 2 * Math.PI) / 60;
      this.fallbackTailAngle = (this.fallbackTailAngle + omega * dt) % (Math.PI * 2);
      this.tailRotor.rotation.x = this.fallbackTailAngle;
    }

    if (state.minigunFiring && this.minigunBarrels.length) {
      this.minigunAngle = (this.minigunAngle + dt * 42) % (Math.PI * 2);
      for (const barrels of this.minigunBarrels) {
        barrels.rotation.z = this.minigunAngle;
      }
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
      const floorY = this.specs.skidBottomY + 0.06;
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
    if (this.weaponsGroup) this.weaponsGroup.visible = false;

    // Shatter main & tail rotors and fling 5 broken blades tangentially by centrifugal force
    if (this.mainRotor) this.mainRotor.visible = false;
    if (this.tailRotor) this.tailRotor.visible = false;

    const baseAngle = typeof impact.mainRotorAngle === 'number'
      ? impact.mainRotorAngle
      : this.fallbackMainAngle;
    const rpmFrac = Math.max(0.2, Math.min(1.2, (impact.rotorRpmPct ?? 100) / 100));
    const releaseSpeed = 20 * rpmFrac; // Tangential fling speed (m/s)
    const blades = this.specs.rotorBlades ?? 5;
    const bladeGeo = new THREE.BoxGeometry(this.specs.rotorRadiusM * 0.72, 0.035, 0.17);
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x1f242b, roughness: 0.55, metalness: 0.35 });

    for (let i = 0; i < blades; i++) {
      const theta = baseAngle + (i * Math.PI * 2) / blades;
      const mesh = new THREE.Mesh(bladeGeo, bladeMat);
      mesh.castShadow = true;
      const rMid = this.specs.rotorRadiusM * 0.45;
      mesh.position.set(
        Math.cos(theta) * rMid,
        this.specs.rotorMastHeightM,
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

  triggerTailRotorDamage() {
    if (this.tailRotorDamaged) return;
    this.tailRotorDamaged = true;
    if (this.tailRotor) this.tailRotor.visible = false;
  }

  resetCrashVisuals() {
    this.isCrashed = false;
    this.tailRotorDamaged = false;
    this.lightsGroup.visible = this.lightsOn;
    if (this.weaponsGroup) this.weaponsGroup.visible = this.weaponsArmed;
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
    this._applyFlatShading(this.group, this.flatShading);
  }
}
