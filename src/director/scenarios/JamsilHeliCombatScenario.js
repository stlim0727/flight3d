import * as THREE from 'three';
import { MD500 } from '../../aircraft/MD500.js';
import { HeliUrbanCombatSim } from '../../combat/HeliUrbanCombatSim.js';
import { tracerDotTexture } from '../../weapons/CannonCombatView.js';
import { JAMSIL_HELI_ORIGIN } from './JamsilHeliDemoScenario.js';
import { clearFlightCrashState } from '../../core/flightSessionState.js';

const MAX_TRACERS = 512;
const MAX_ROCKETS = 64;
const WAVE_RESPAWN_DELAY_SEC = 4.0;

/**
 * Seoul Jamsil MD 500 vs MD 500 urban air combat scenario (2v2 between high-rise towers).
 *
 * Uses pure HeliUrbanCombatSim + HelicopterPhysics + HelicopterCombatPilot:
 *   - Twin M134 7.62mm Miniguns + twin M260 7-tube Hydra 70 rocket pods on all 4 MD 500s
 *   - Buildings act as real physical cover, LOS blockers, and collision obstacles
 *   - Alpha-1 is synced to the simulator's primary MD 500 so chase/cockpit cameras follow the action
 *   - Alpha-2, Red-1, and Red-2 render as live 3D MD500 helicopters with faction markers
 */
export class JamsilHeliCombatScenario {
  static STAGES = Object.freeze({
    IDLE: 0,
    ENGAGE: 1,
    COMPLETED: 2,
  });

  constructor(director = null) {
    this.director = director;
    this.combatSim = null;
    this.stage = 'IDLE';
    this.completed = false;
    this.result = { status: 'pending', alphaKills: 0, redKills: 0 };
    this._visualRoot = null;
    this._unitViews = new Map();
    this._tracerPoints = null;
    this._tracerPositions = null;
    this._rocketPoints = null;
    this._rocketPositions = null;
    this._respawnTimer = 0;
  }

  enterStage(newStage) {
    const { STAGES } = JamsilHeliCombatScenario;
    if (newStage === STAGES.ENGAGE) {
      this.start();
      this.director?.updateBanner?.(
        'MD 500 · 잠실 시가지 공중전',
        'M134 미니건과 하이드라 70 로켓을 장착한 MD 500 2대2 편대가 빌딩 사이에서 교전합니다.',
      );
      return;
    }
    const name = Object.entries(STAGES).find(([, v]) => v === newStage)?.[0];
    if (name) this.stage = name;
  }

  start(x0 = 0, z0 = 0, gY0 = 0) {
    this._cleanupVisuals();
    const sim = this.director?.sim;
    const isDirectorStart = arguments.length === 0;
    if (isDirectorStart && sim) {
      if (sim.world?.setCustomOrigin) {
        sim.world.setCustomOrigin(
          { latitude: JAMSIL_HELI_ORIGIN.latitude, longitude: JAMSIL_HELI_ORIGIN.longitude },
          sim.scene ?? null,
        );
        x0 = 0;
        z0 = 0;
      } else if (sim.position) {
        x0 = sim.position.x ?? 0;
        z0 = sim.position.z ?? 0;
      }
      gY0 = sim.currentTerrain?.getHeight?.(x0, z0)
        ?? sim.terrainProviderOverride?.getHeight?.(x0, z0)
        ?? 0;
    }

    const terrainHeight = (x, z) => (
      sim?.currentTerrain?.getHeight?.(x, z)
      ?? sim?.terrainProviderOverride?.getHeight?.(x, z)
      ?? gY0
    );

    this.combatSim = new HeliUrbanCombatSim({
      origin: { x: x0, z: z0, groundY: gY0 },
      terrainHeight,
      includeLeadAi: true,
    });
    this.combatSim.spawnDefaultSquadrons(x0, z0, gY0);

    const lead = this.combatSim.getLeadUnit();
    if (sim && lead) {
      sim.position?.set?.(lead.position.x, lead.position.y, lead.position.z);
      sim.linearVelocity?.set?.(lead.velocity.x, lead.velocity.y, lead.velocity.z);
      sim.quaternion?.copy?.(lead.quaternion);
      clearFlightCrashState(sim);
      sim.aircraft?.setWeaponsArmed?.(true);
      if (sim.helicopterPhysics) {
        sim.helicopterPhysics.reset({
          x: lead.position.x,
          y: lead.position.y,
          z: lead.position.z,
          headingRad: 0,
          engineOn: true,
        });
        sim.helicopterPhysics.velocity = [lead.velocity.x, lead.velocity.y, lead.velocity.z];
      }
      if (sim.telemetry) {
        sim.telemetry.onGround = false;
        sim.telemetry.agl = Math.max(0, lead.position.y - gY0);
        sim.telemetry.radioAltFt = sim.telemetry.agl / 0.3048;
      }
    }

    if (sim?.scene && typeof document !== 'undefined') {
      this._initVisuals(sim.scene);
    }

    this.stage = 'ENGAGE';
    this.completed = false;
    this._respawnTimer = 0;
    this.result = { status: 'pending', alphaKills: 0, redKills: 0 };
  }

  _initVisuals(scene) {
    const root = new THREE.Group();
    root.name = 'MD500_UrbanCombatRoot';
    scene.add(root);
    this._visualRoot = root;

    // Spawn 3D MD500 visuals for all combatants; hide whichever unit currently owns sim.aircraft
    for (const unit of this.combatSim.units) {
      const model = new MD500();
      model.setWeaponsArmed(true);
      const isHostile = unit.faction === 'hostile';
      const markerColor = isHostile ? 0xff3b30 : 0x2f9cff;
      const marker = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.95, 0),
        new THREE.MeshBasicMaterial({ color: markerColor, depthWrite: false }),
      );
      marker.position.set(0, 3.1, 0);
      model.group.add(marker);
      model.group.position.copy(unit.position);
      model.group.quaternion.copy(unit.quaternion);
      model.group.visible = !unit.isLead;
      root.add(model.group);
      this._unitViews.set(unit.id, model);
    }

    const glowTex = tracerDotTexture();

    // Shared tracer cloud for all 4 helicopters' twin M134 miniguns
    this._tracerPositions = new Float32Array(MAX_TRACERS * 3);
    const tGeo = new THREE.BufferGeometry();
    const tAttr = new THREE.BufferAttribute(this._tracerPositions, 3);
    tAttr.setUsage(THREE.DynamicDrawUsage);
    tGeo.setAttribute('position', tAttr);
    tGeo.setDrawRange(0, 0);
    this._tracerPoints = new THREE.Points(
      tGeo,
      new THREE.PointsMaterial({
        map: glowTex,
        color: 0xffc857,
        size: 3.4,
        transparent: true,
        opacity: 0.98,
        alphaTest: 0.02,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      }),
    );
    this._tracerPoints.name = 'MD500_UrbanTracers';
    this._tracerPoints.frustumCulled = false;
    root.add(this._tracerPoints);

    // Shared flame/smoke point cloud for Hydra 70 rockets in flight
    this._rocketPositions = new Float32Array(MAX_ROCKETS * 3);
    const rGeo = new THREE.BufferGeometry();
    const rAttr = new THREE.BufferAttribute(this._rocketPositions, 3);
    rAttr.setUsage(THREE.DynamicDrawUsage);
    rGeo.setAttribute('position', rAttr);
    rGeo.setDrawRange(0, 0);
    this._rocketPoints = new THREE.Points(
      rGeo,
      new THREE.PointsMaterial({
        map: glowTex,
        color: 0xff6e2b,
        size: 6.8,
        transparent: true,
        opacity: 0.98,
        alphaTest: 0.02,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      }),
    );
    this._rocketPoints.name = 'MD500_UrbanRockets';
    this._rocketPoints.frustumCulled = false;
    root.add(this._rocketPoints);
  }

  _cleanupVisuals() {
    if (this._visualRoot) {
      this._visualRoot.parent?.remove?.(this._visualRoot);
      this._visualRoot.traverse((obj) => {
        if (obj.geometry?.dispose) obj.geometry.dispose();
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) m?.dispose?.();
        }
      });
    }
    this._visualRoot = null;
    this._unitViews.clear();
    this._tracerPoints = null;
    this._tracerPositions = null;
    this._rocketPoints = null;
    this._rocketPositions = null;
  }

  stop() {
    this._cleanupVisuals();
    this.combatSim = null;
    this.stage = 'IDLE';
    this.result = this.completed
      ? { ...this.result, status: 'completed' }
      : { ...this.result, status: 'cancelled' };
  }

  recordFailure(crashResult) {
    this.result = { ...this.result, status: 'failed', reason: crashResult?.reason ?? 'crash' };
  }

  _collectBuildings(sim) {
    const lead = this.combatSim?.getLeadUnit();
    const px = lead?.position.x ?? 0;
    const pz = lead?.position.z ?? 0;
    const foliageBuildings = sim?.foliage?.buildingData;
    const geoBuildings = sim?.currentTerrain?.geographicBuildingLayer?.getNearbyObstacles?.(px, pz, 320)
      ?? sim?.collisionDetector?.terrain?.geographicBuildingLayer?.getNearbyObstacles?.(px, pz, 320);
    if (Array.isArray(geoBuildings) && geoBuildings.length > 0) {
      return Array.isArray(foliageBuildings) && foliageBuildings.length > 0
        ? [...foliageBuildings, ...geoBuildings]
        : geoBuildings;
    }
    return foliageBuildings ?? null;
  }

  update(dt = 1 / 60) {
    if (!this.combatSim) return null;
    const sim = this.director?.sim;

    // Re-anchor combat arena elevation once Seoul Jamsil DEM tile streams in
    if (sim) {
      const liveGroundY = sim.currentTerrain?.getHeight?.(this.combatSim.origin.x, this.combatSim.origin.z)
        ?? sim.terrainProviderOverride?.getHeight?.(this.combatSim.origin.x, this.combatSim.origin.z);
      if (Number.isFinite(liveGroundY)) {
        this.combatSim.reanchorGroundElevation(liveGroundY);
      }
    }

    const buildings = this._collectBuildings(sim);
    const events = this.combatSim.step(dt, buildings);

    // Sync active lead helicopter (auto-promotes a survivor if ALPHA-1 is downed)
    const lead = this.combatSim.getLeadUnit();
    if (sim && lead) {
      sim.position?.copy?.(lead.position);
      sim.linearVelocity?.copy?.(lead.velocity);
      sim.quaternion?.copy?.(lead.quaternion);
      if (sim.controls && lead.lastControls) {
        // Keep PhysicsIntegrator aligned with combat AI instead of fighting it with stale controls
        sim.controls.throttle = lead.lastControls.collective;
        sim.controls.virtualElevator = lead.lastControls.elevator;
        sim.controls.virtualAileron = lead.lastControls.aileron;
        sim.controls.virtualRudder = lead.lastControls.rudder;
      }
      if (sim.helicopterPhysics) {
        sim.helicopterPhysics.position = [lead.position.x, lead.position.y, lead.position.z];
        sim.helicopterPhysics.velocity = [lead.velocity.x, lead.velocity.y, lead.velocity.z];
        sim.helicopterPhysics.quaternion = [lead.quaternion.x, lead.quaternion.y, lead.quaternion.z, lead.quaternion.w];
        sim.helicopterPhysics.angularVelocity = [...lead.physics.angularVelocity];
      }
      if (sim.telemetry) {
        const gY = sim.currentTerrain?.getHeight?.(lead.position.x, lead.position.z) ?? this.combatSim.origin.groundY;
        sim.telemetry.onGround = false;
        sim.telemetry.agl = Math.max(0, lead.position.y - gY);
        sim.telemetry.radioAltFt = sim.telemetry.agl / 0.3048;
        sim.telemetry.minigunFiring = lead.lastFireGun && lead.alive;
      }
      sim.aircraft?.update?.(dt, {
        ...(sim.telemetry ?? {}),
        mainRotorAngle: lead.physics.mainRotorAngle,
        tailRotorAngle: lead.physics.tailRotorAngle,
        minigunFiring: lead.lastFireGun && lead.alive,
      });
    }

    // Sync all 3D MD500 models (hide whichever unit is currently rendered via sim.aircraft)
    for (const unit of this.combatSim.units) {
      const view = this._unitViews.get(unit.id);
      if (!view) continue;
      view.group.visible = !unit.isLead;
      view.group.position.copy(unit.position);
      view.group.quaternion.copy(unit.quaternion);
      if (!unit.alive && !view.isCrashed) {
        view.triggerCrashVisuals?.({ mainRotorAngle: unit.physics.mainRotorAngle, rotorRpmPct: 100 });
      }
      view.update(dt, {
        mainRotorAngle: unit.physics.mainRotorAngle,
        tailRotorAngle: unit.physics.tailRotorAngle,
        minigunFiring: unit.lastFireGun && unit.alive,
      });
    }

    // Sync tracer & rocket point clouds
    if (this._tracerPoints && this._tracerPositions) {
      let tCount = 0;
      let rCount = 0;
      for (const unit of this.combatSim.units) {
        for (const bullet of unit.cannon.bullets) {
          if (tCount >= MAX_TRACERS) break;
          bullet.position.toArray(this._tracerPositions, tCount * 3);
          tCount += 1;
        }
        for (const rocket of unit.rockets.rockets) {
          if (rCount >= MAX_ROCKETS) break;
          rocket.position.toArray(this._rocketPositions, rCount * 3);
          rCount += 1;
        }
      }
      this._tracerPoints.geometry.setDrawRange(0, tCount);
      if (tCount > 0) this._tracerPoints.geometry.attributes.position.needsUpdate = true;
      if (this._rocketPoints && this._rocketPositions) {
        this._rocketPoints.geometry.setDrawRange(0, rCount);
        if (rCount > 0) this._rocketPoints.geometry.attributes.position.needsUpdate = true;
      }
    }

    // Spawn explosion bursts on kills, downed-wreck ground crashes, and rocket impacts.
    // ExplosionSystem.spawnExplosion expects { point, type, speedKnots } as its first arg!
    for (const ev of events) {
      if (ev.type === 'kill' || ev.type === 'rocketImpact' || ev.type === 'wreckImpact') {
        const isBig = ev.type === 'kill' || ev.type === 'wreckImpact';
        sim?.explosionSystem?.spawnExplosion?.(
          {
            point: ev.position.clone(),
            type: ev.type === 'wreckImpact' ? 'GROUND' : 'AIR',
            speedKnots: isBig ? 75 : 42,
          },
          new THREE.Vector3(),
          {
            intensity: isBig ? 1.65 : 1.0,
            detonation: true,
          },
        );
      }
    }

    this.result.alphaKills = this.combatSim.alphaKills;
    this.result.redKills = this.combatSim.redKills;

    if (this.combatSim.isFinished()) {
      this._respawnTimer += dt;
      if (!this.completed) {
        this.completed = true;
        this.stage = 'COMPLETED';
        this.result.status = 'completed';
        const alphaAlive = this.combatSim.getAliveByFaction('friendly').length;
        this.director?.updateBanner?.(
          alphaAlive > 0 ? '교전 종료 · ALPHA 편대 승리' : '교전 종료 · RED 편대 승리',
          `격추 현황 — ALPHA ${this.combatSim.alphaKills} : ${this.combatSim.redKills} RED · 다음 교전 준비 중...`,
        );
      }
      // Auto-respawn a fresh 2v2 wave in demo mode so the camera never hangs frozen after a kill
      if (sim && this._respawnTimer >= WAVE_RESPAWN_DELAY_SEC) {
        const { x, z, groundY } = this.combatSim.origin;
        this._respawnTimer = 0;
        this.completed = false;
        this.stage = 'ENGAGE';
        this.combatSim.spawnDefaultSquadrons(x, z, groundY);
        for (const unit of this.combatSim.units) {
          const view = this._unitViews.get(unit.id);
          if (view) {
            view.resetCrashVisuals?.();
            view.setWeaponsArmed(true);
            view.group.visible = !unit.isLead;
          }
        }
        this.director?.updateBanner?.(
          'MD 500 · 잠실 시가지 공중전 (새 라운드)',
          'ALPHA 2기 vs RED 2기 교전을 재개합니다.',
        );
      }
    } else if (this.director?.updateBanner && (this.combatSim.tick % 30 === 0)) {
      const aAlive = this.combatSim.getAliveByFaction('friendly').length;
      const rAlive = this.combatSim.getAliveByFaction('hostile').length;
      this.director.updateBanner(
        'MD 500 · 잠실 시가지 공중전',
        `ALPHA ${aAlive}기 vs RED ${rAlive}기 · 격추 ${this.combatSim.alphaKills}:${this.combatSim.redKills}`,
      );
    }

    return lead?.lastControls ?? null;
  }
}
