import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { wgs84ToLocal } from '../geospatial/TileCoordinateSystem.js';

import { crossedArrestingWire, guideCarrierApproach } from '../arena/carrierLandingGuidance.js';
import { createLandingSignalPanel, mountCarrierLandingGuidance } from '../arena/CarrierLandingGuidanceView.js';

const DEG_TO_RAD = Math.PI / 180;
const KNOTS_TO_MPS = 0.514444;

/**
 * Pure kinematic & flight-deck surface model for one addon vessel (carrier or
 * surface ship). World frame: +x east, +z south, +y up, heading 0 = north (-z).
 * Ship local frame: +x starboard, +y up from waterline, -z bow.
 */
export class VesselInstance {
  constructor({ id, descriptor, faction = 'neutral', x = 0, y = 0, z = 0, headingDeg = 0, speedKnots = 0 }) {
    this.id = id ?? descriptor.id;
    this.descriptor = descriptor;
    this.faction = faction;
    this.position = { x, y, z };
    this.headingDeg = headingDeg;
    this.speedMps = Number.isFinite(speedKnots) ? speedKnots * KNOTS_TO_MPS : 0;
    this.velocity = { x: 0, y: 0, z: 0 };
    this._syncVelocity();
    // Vessel-local metres measured from the waterline, using the GLB axes.
    this.collisionBoxes = (descriptor.collisionBoxes ?? []).map(({ min, max }) =>
      new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max)));
    this.antiAir = descriptor.antiAir
      ? (Array.isArray(descriptor.antiAir.mounts) ? descriptor.antiAir.mounts : [descriptor.antiAir])
        .map((mount, index) => ({
          id: `${this.id}-aa-${index + 1}`,
          faction: mount.faction ?? descriptor.antiAir.faction ?? faction,
          mount: { x: mount.x ?? mount.offset?.[0] ?? 0, y: mount.y ?? mount.offset?.[1] ?? 0, z: mount.z ?? mount.offset?.[2] ?? 0 },
          rangeM: mount.rangeM ?? descriptor.antiAir.rangeM ?? 3000,
          burstIntervalSec: mount.burstIntervalSec ?? descriptor.antiAir.burstIntervalSec ?? 0.6,
          roundsPerBurst: mount.roundsPerBurst ?? descriptor.antiAir.roundsPerBurst ?? 3,
          hitChance: mount.hitChance ?? descriptor.antiAir.hitChance ?? 0.12,
          damagePerHit: mount.damagePerHit ?? descriptor.antiAir.damagePerHit ?? 0.045,
          minimumAltitudeM: mount.minimumAltitudeM ?? descriptor.antiAir.minimumAltitudeM ?? 20,
          maximumAltitudeM: mount.maximumAltitudeM ?? descriptor.antiAir.maximumAltitudeM ?? 4000,
          seed: mount.seed ?? descriptor.antiAir.seed,
          nextBurstSec: 0,
          burstIndex: 0,
          roundsFired: 0,
        }))
      : [];
  }

  _syncVelocity() {
    const rad = this.headingDeg * DEG_TO_RAD;
    this.velocity.x = Math.sin(rad) * this.speedMps;
    this.velocity.y = 0;
    this.velocity.z = -Math.cos(rad) * this.speedMps;
  }

  update(dt, waterHeightFn = null) {
    const stepDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this._syncVelocity();
    this.position.x += this.velocity.x * stepDt;
    this.position.z += this.velocity.z * stepDt;
    if (typeof waterHeightFn === 'function') {
      const h = waterHeightFn(this.position.x, this.position.z);
      this.position.y = Number.isFinite(h) ? h : 0;
    }
  }

  /** Transform world (x, z) into vessel-local (lx starboard, lz aft). */
  worldToLocalXZ(worldX, worldZ) {
    const dx = worldX - this.position.x;
    const dz = worldZ - this.position.z;
    const rad = this.headingDeg * DEG_TO_RAD;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    // Forward unit vector is (sin, -cos); Right unit vector is (cos, sin).
    const lx = dx * cos + dz * sin;
    const lz = -(dx * sin - dz * cos);
    return { lx, lz };
  }

  /** Transform vessel-local (lx starboard, lz aft) into world (x, z). */
  localToWorldXZ(lx, lz) {
    const rad = this.headingDeg * DEG_TO_RAD;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return {
      x: this.position.x + lx * cos - lz * sin,
      z: this.position.z + lx * sin + lz * cos,
    };
  }

  /**
   * Query the flight deck surface at world (x, z). Returns null when the vessel
   * has no flightDeck or (x, z) lies outside the deck rectangle.
   */
  sampleDeckSurface(worldX, worldZ) {
    const deck = this.descriptor?.flightDeck;
    if (!deck) return null;
    const { lx, lz } = this.worldToLocalXZ(worldX, worldZ);
    const ox = deck.offsetX ?? 0;
    const oz = deck.offsetZ ?? 0;
    const halfW = deck.widthM * 0.5;
    const halfL = deck.lengthM * 0.5;
    if (lx < ox - halfW || lx > ox + halfW || lz < oz - halfL || lz > oz + halfL) {
      return null;
    }
    const arrestor = deck.arrestorZone;
    const inArrestorZone = Boolean(
      arrestor
      && Number.isFinite(arrestor.minZ)
      && Number.isFinite(arrestor.maxZ)
      && lz >= arrestor.minZ
      && lz <= arrestor.maxZ,
    );
    return {
      onDeck: true,
      vesselId: this.id,
      heightM: this.position.y + deck.heightM,
      deckVelocity: { x: this.velocity.x, y: 0, z: this.velocity.z },
      localX: lx,
      localZ: lz,
      inArrestorZone,
      arrestorDecelMps2: inArrestorZone ? (arrestor.decelMps2 ?? 18) : 0,
    };
  }

  /** World pose where a deck run along a launch slot's line leaves the bow, clearanceM ahead of the deck. */
  bowExitWorldPose(slotIndex = 0, clearanceM = 0) {
    const deck = this.descriptor?.flightDeck;
    const slot = this.launchSlotWorldPose(slotIndex);
    if (!deck || !slot) return null;
    const { lx } = this.worldToLocalXZ(slot.x, slot.z);
    const { x, z } = this.localToWorldXZ(lx, (deck.offsetZ ?? 0) - deck.lengthM * 0.5 - clearanceM);
    return { ...slot, x, z };
  }

  /** World spawn pose for an aircraft positioned on a declared launch slot. */
  launchSlotWorldPose(slotIndex = 0) {
    const deck = this.descriptor?.flightDeck;
    if (!deck) return null;
    const slots = Array.isArray(deck.launchSlots) && deck.launchSlots.length > 0
      ? deck.launchSlots
      : [{ id: 'default', x: deck.offsetX ?? 0, z: (deck.offsetZ ?? 0) + deck.lengthM * 0.35, headingOffsetDeg: 0 }];
    const slot = slots[Math.max(0, Math.min(slotIndex, slots.length - 1))];
    const { x, z } = this.localToWorldXZ(slot.x ?? 0, slot.z ?? 0);
    return {
      x,
      y: this.position.y + deck.heightM,
      z,
      headingDeg: (this.headingDeg + (slot.headingOffsetDeg ?? 0) + 360) % 360,
      deckVelocity: { x: this.velocity.x, y: 0, z: this.velocity.z },
    };
  }
}

/**
 * Scene-side manager for addon vessels (carriers, escorts). Loads GLB assets
 * on demand in browser environments and exposes a moving flight-deck height
 * adapter for LandingGear / CollisionDetector.
 */
export class AddonVesselLayer {
  constructor(scene = null, { water = null } = {}) {
    this.scene = scene;
    this.water = water;
    this.group = new THREE.Group();
    this.group.name = 'AddonVessels';
    if (this.scene) this.scene.add(this.group);
    this.vessels = [];
    this.views = new Map();
    this.guidanceViews = new Map();
    this.hookTip = new THREE.Vector3();
    this._clearGeneration = 0;
    this._nextInstanceId = 0;
    this._loader = typeof window !== 'undefined' ? new GLTFLoader() : null;
  }

  checkCollision(worldProbes) {
    const local = new THREE.Vector3();
    const closest = new THREE.Vector3();
    for (const vessel of this.vessels) {
      if (vessel.collisionBoxes.length === 0) continue;
      for (const probe of worldProbes) {
        const { lx, lz } = vessel.worldToLocalXZ(probe.pos.x, probe.pos.z);
        local.set(lx, probe.pos.y - vessel.position.y, lz);
        for (const box of vessel.collisionBoxes) {
          box.clampPoint(local, closest);
          if (closest.distanceToSquared(local) <= probe.radius ** 2) {
            return { point: probe.pos.clone(), get part() { return probe.desc; } };
          }
        }
      }
    }
    return null;
  }

  _disposeObjectTree(object) {
    if (!object) return;
    object.traverse(node => {
      if (!node.isMesh) return;
      node.geometry?.dispose?.();
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of materials) {
        if (!material) continue;
        for (const value of Object.values(material)) {
          if (value?.isTexture) value.dispose?.();
        }
        material.dispose?.();
      }
    });
  }

  spawnVessel(placement, descriptor, { origin = null } = {}) {
    if (!descriptor) throw new Error('vessel descriptor is required');
    let x = placement?.start?.x ?? 0;
    let z = placement?.start?.z ?? 0;
    if (origin && Number.isFinite(placement?.start?.latitude) && Number.isFinite(placement?.start?.longitude)) {
      [x, z] = wgs84ToLocal(placement.start.latitude, placement.start.longitude, origin);
    }
    const baseId = placement?.id ?? descriptor.id;
    const uniqueId = this.views.has(baseId) ? `${baseId}#${++this._nextInstanceId}` : baseId;
    const instance = new VesselInstance({
      id: uniqueId,
      descriptor,
      faction: placement?.faction ?? 'neutral',
      x,
      y: 0,
      z,
      headingDeg: placement?.start?.headingDeg ?? 0,
      speedKnots: placement?.start?.speedKnots ?? 0,
    });
    this.vessels.push(instance);
    this.replayRecorder?.registerVessel?.(instance, descriptor);

    const root = new THREE.Group();
    root.name = `AddonVessel_${instance.id}`;
    root.rotation.order = 'YXZ';
    root.position.set(instance.position.x, instance.position.y, instance.position.z);
    root.rotation.y = -instance.headingDeg * DEG_TO_RAD;
    this.group.add(root);
    this.views.set(instance.id, root);
    if (this.scene && descriptor.flightDeck?.landingGuidance) {
      this.guidanceViews.set(instance, mountCarrierLandingGuidance(root, descriptor.flightDeck));
    }

    const gen = this._clearGeneration;
    if (this._loader && descriptor.model?.url) {
      this._loader.load(descriptor.model.url, gltf => {
        if (gen !== this._clearGeneration || this.views.get(instance.id) !== root) {
          this._disposeObjectTree(gltf.scene);
          return;
        }
        gltf.scene.traverse(node => {
          if (node.isMesh) {
            node.castShadow = true;
            node.receiveShadow = true;
          }
        });
        root.add(gltf.scene);
      }, undefined, error => {
        console.error(`Addon vessel GLB failed to load (${instance.id}):`, error);
      });
    }
    return instance;
  }

  clear() {
    this._clearGeneration += 1;
    for (const root of this.views.values()) {
      this._disposeObjectTree(root);
      this.group.remove(root);
    }
    this.views.clear();
    this.guidanceViews.clear();
    this.signalPanel?.remove();
    this.signalPanel = null;
    this.arrestment = null;
    this.vessels = [];
  }

  update(dt, totalTime = 0) {
    const waterFn = this.water?.getWaveHeight
      ? (x, z) => this.water.getWaveHeight(x, z, totalTime)
      : null;
    for (const vessel of this.vessels) {
      vessel.update(dt, waterFn);
      const root = this.views.get(vessel.id);
      if (root) {
        root.position.set(vessel.position.x, vessel.position.y, vessel.position.z);
        root.rotation.y = -vessel.headingDeg * DEG_TO_RAD;
      }
    }
  }

  updateLandingGuidance(sim, active) {
    if (this.signalPanel) this.signalPanel.hidden = true;
    let selected;
    for (const [vessel, draw] of this.guidanceViews) {
      const guidance = vessel.descriptor.flightDeck.landingGuidance;
      const profile = guidance.aircraft[sim.currentAircraftId];
      const occupied = (sim.missileCombat?.targets ?? []).some(target => {
        if (!target.alive || !target.position) return false;
        const deck = vessel.sampleDeckSurface(target.position.x, target.position.z);
        return deck && Math.abs(target.position.y - deck.heightM) < 6;
      });
      const approach = active && profile && typeof profile === 'object'
        ? guideCarrierApproach(vessel, sim.position, sim.aero.windWorld, sim.telemetry, profile, occupied)
        : null;
      if (guidance.kind === 'lso' && approach?.signal && (!selected || approach.range < selected.approach.range)) {
        selected = { draw, approach };
      }
      draw(approach, sim.totalSimTime, null, sim.sky?.sunPosition.y < -0.05);
    }
    if (selected) {
      this.signalPanel ??= createLandingSignalPanel();
      selected.draw(selected.approach, sim.totalSimTime, this.signalPanel, sim.sky?.sunPosition.y < -0.05);
    }
  }

  applyArrestment(sim, dt, grounded) {
    if (sim.gear.gearState < 0.95 || sim.isCrashed) {
      this.arrestment = null;
      return;
    }
    const surface = this.deckSurfaceAt(sim.position.x, sim.position.z);
    if (!surface) {
      this.arrestment = null;
      if (grounded) return;
      // Arm on final behind the stern. A deck launch or taxi across the same
      // wires must never deploy a hook.
      for (const vessel of this.vessels) {
        const deck = vessel.descriptor.flightDeck;
        if (!deck?.arrestorZone?.wireCount || !Object.hasOwn(deck.landingGuidance?.aircraft ?? {}, sim.currentAircraftId)) continue;
        const { lx, lz } = vessel.worldToLocalXZ(sim.position.x, sim.position.z);
        const range = lz - (deck.offsetZ ?? 0) - deck.lengthM / 2;
        const height = sim.position.y - vessel.position.y - deck.heightM;
        if (range >= 0 && range < 60 && height >= 0 && height < 30
          && Math.abs(lx - (deck.offsetX ?? 0)) < deck.widthM / 2) {
          this.arrestment = { vessel, aircraftId: sim.currentAircraftId, wire: null, previous: null, stopped: false };
          break;
        }
      }
      return;
    }
    const state = this.arrestment;
    if (state?.vessel.id !== surface.vesselId || state.aircraftId !== sim.currentAircraftId) {
      this.arrestment = null;
      return;
    }
    const vessel = state.vessel;
    const deck = vessel.descriptor.flightDeck;
    const profile = deck.landingGuidance.aircraft[state.aircraftId];
    // This pack couples the hook to the gear. Its compliant tip rides on the
    // deck when the wheels are loaded, and clears the deck on a go-around.
    const point = this.hookTip.set(0, -(sim.gear.cgGroundHeightM ?? 1.3), profile.hookAftM)
      .applyQuaternion(sim.quaternion).add(sim.position);
    const local = vessel.worldToLocalXZ(point.x, point.z);
    const height = point.y - surface.heightM;
    const current = { x: local.lx, z: local.lz, y: grounded ? Math.max(0, height) : height };
    if (state.wire === null && grounded) state.wire = crossedArrestingWire(deck, state.previous, current);
    state.previous = current;
    if (state.wire === null) return;
    if (state.stopped && sim.controls?.throttle > 0.85) {
      this.arrestment = null;
      return;
    }
    if (!grounded && sim.position.y - surface.heightM > (sim.gear.cgGroundHeightM ?? 1.3) + 1.5) {
      this.arrestment = null;
      return;
    }
    const { x, z } = surface.deckVelocity;
    const vx = sim.linearVelocity.x - x;
    const vz = sim.linearVelocity.z - z;
    const speed = Math.hypot(vx, vz);
    const factor = speed > 0 ? Math.max(0, 1 - (deck.arrestorZone.decelMps2 ?? 18) * dt / speed) : 0;
    sim.linearVelocity.x = x + vx * factor;
    sim.linearVelocity.z = z + vz * factor;
    if (factor === 0) state.stopped = true;
  }

  wireEngaged(vesselId) {
    const vessel = this.vessels.find(item => item.id === vesselId);
    if (!vessel?.descriptor.flightDeck?.arrestorZone?.wireCount) return undefined;
    return this.arrestment?.vessel === vessel && this.arrestment.wire !== null;
  }

  passedArrestingWires(vesselId) {
    const state = this.arrestment;
    return state?.vessel.id === vesselId && state.previous?.z < state.vessel.descriptor.flightDeck.arrestorZone.minZ;
  }

  /** Highest flight deck surface under (worldX, worldZ), or null. */
  deckSurfaceAt(worldX, worldZ) {
    let best = null;
    for (const vessel of this.vessels) {
      const sample = vessel.sampleDeckSurface(worldX, worldZ);
      if (sample && (!best || sample.heightM > best.heightM)) {
        best = sample;
      }
    }
    return best;
  }

  /** Wrap a base terrain height callback so moving carrier decks act as solid ground. */
  wrapTerrainHeight(baseGetHeight) {
    return (x, z) => {
      const base = typeof baseGetHeight === 'function' ? baseGetHeight(x, z) : 0;
      const deck = this.deckSurfaceAt(x, z);
      return deck ? Math.max(base, deck.heightM) : base;
    };
  }
}
