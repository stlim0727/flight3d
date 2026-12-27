import * as THREE from 'three';
import { MD500 } from '../../aircraft/MD500.js';
import { HeliUrbanCombatSim } from '../../combat/HeliUrbanCombatSim.js';
import { JAMSIL_HELI_ORIGIN } from './JamsilHeliDemoScenario.js';
import { clearFlightCrashState } from '../../core/flightSessionState.js';

const MAX_TRACERS = 512;
const MAX_ROCKETS = 64;
const WAVE_RESPAWN_DELAY_SEC = 4.0;
const HIT_AUDIO_COOLDOWN_SEC = 0.09;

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
    this._tracerLines = null;
    this._tracerPositions = null;
    this._tracerColors = null;
    this._rocketLines = null;
    this._rocketPositions = null;
    this._rocketColors = null;
    this._respawnTimer = 0;
    this._hitAudioCooldown = 0;
    this._audioGunActive = false;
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

    // Sharp glowing LineSegments tracers for all 4 helicopters' twin M134 miniguns.
    // Vertex color fades from hot orange-red tail to razor-sharp white-gold tip.
    this._tracerPositions = new Float32Array(MAX_TRACERS * 6);
    this._tracerColors = new Float32Array(MAX_TRACERS * 6);
    const tGeo = new THREE.BufferGeometry();
    const tPosAttr = new THREE.BufferAttribute(this._tracerPositions, 3);
    tPosAttr.setUsage(THREE.DynamicDrawUsage);
    const tColAttr = new THREE.BufferAttribute(this._tracerColors, 3);
    tColAttr.setUsage(THREE.DynamicDrawUsage);
    tGeo.setAttribute('position', tPosAttr);
    tGeo.setAttribute('color', tColAttr);
    tGeo.setDrawRange(0, 0);
    this._tracerLines = new THREE.LineSegments(
      tGeo,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.98,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this._tracerLines.name = 'MD500_UrbanTracers';
    this._tracerLines.frustumCulled = false;
    root.add(this._tracerLines);

    // Sharp blazing exhaust streaks for Hydra 70 rockets in flight
    this._rocketPositions = new Float32Array(MAX_ROCKETS * 6);
    this._rocketColors = new Float32Array(MAX_ROCKETS * 6);
    const rGeo = new THREE.BufferGeometry();
    const rPosAttr = new THREE.BufferAttribute(this._rocketPositions, 3);
    rPosAttr.setUsage(THREE.DynamicDrawUsage);
    const rColAttr = new THREE.BufferAttribute(this._rocketColors, 3);
    rColAttr.setUsage(THREE.DynamicDrawUsage);
    rGeo.setAttribute('position', rPosAttr);
    rGeo.setAttribute('color', rColAttr);
    rGeo.setDrawRange(0, 0);
    this._rocketLines = new THREE.LineSegments(
      rGeo,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 1.0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this._rocketLines.name = 'MD500_UrbanRockets';
    this._rocketLines.frustumCulled = false;
    root.add(this._rocketLines);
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
    this._tracerLines = null;
    this._tracerPositions = null;
    this._tracerColors = null;
    this._rocketLines = null;
    this._rocketPositions = null;
    this._rocketColors = null;
  }

  _stopWeaponAudio() {
    if (!this._audioGunActive) return;
    this._audioGunActive = false;
    const sim = this.director?.sim;
    if (sim?.audioCoordinator?.syncGunAudio) sim.audioCoordinator.syncGunAudio(false, 0);
    else sim?.audio?.stopGunFire?.();
  }

  stop() {
    this._stopWeaponAudio();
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

    // Sync sharp velocity-aligned tracer & rocket glowing line segments
    if (this._tracerLines && this._tracerPositions && this._tracerColors) {
      let tCount = 0;
      let rCount = 0;
      for (const unit of this.combatSim.units) {
        for (const bullet of unit.cannon.bullets) {
          if (tCount >= MAX_TRACERS) break;
          const vx = bullet.velocity.x;
          const vy = bullet.velocity.y;
          const vz = bullet.velocity.z;
          const speed = Math.hypot(vx, vy, vz) || 1;
          // Optical motion-blur streak length scaled to physical bullet speed (~853 m/s -> ~22 m)
          const len = Math.max(9, Math.min(28, speed * 0.026));
          const inv = len / speed;
          const base = tCount * 6;
          // Tail (hot orange-red fading toward bright core)
          this._tracerPositions[base] = bullet.position.x - vx * inv;
          this._tracerPositions[base + 1] = bullet.position.y - vy * inv;
          this._tracerPositions[base + 2] = bullet.position.z - vz * inv;
          this._tracerColors[base] = 1.0;
          this._tracerColors[base + 1] = 0.28;
          this._tracerColors[base + 2] = 0.02;
          // Tip (razor-sharp glowing white-gold)
          this._tracerPositions[base + 3] = bullet.position.x;
          this._tracerPositions[base + 4] = bullet.position.y;
          this._tracerPositions[base + 5] = bullet.position.z;
          this._tracerColors[base + 3] = 1.0;
          this._tracerColors[base + 4] = 0.96;
          this._tracerColors[base + 5] = 0.72;
          tCount += 1;
        }
        for (const rocket of unit.rockets.rockets) {
          if (rCount >= MAX_ROCKETS) break;
          const vx = rocket.velocity.x;
          const vy = rocket.velocity.y;
          const vz = rocket.velocity.z;
          const speed = Math.hypot(vx, vy, vz) || 1;
          const len = Math.max(11, Math.min(26, speed * 0.06));
          const inv = len / speed;
          const base = rCount * 6;
          // Exhaust tail (deep amber)
          this._rocketPositions[base] = rocket.position.x - vx * inv;
          this._rocketPositions[base + 1] = rocket.position.y - vy * inv;
          this._rocketPositions[base + 2] = rocket.position.z - vz * inv;
          this._rocketColors[base] = 1.0;
          this._rocketColors[base + 1] = 0.35;
          this._rocketColors[base + 2] = 0.05;
          // Rocket head (blazing white-orange)
          this._rocketPositions[base + 3] = rocket.position.x;
          this._rocketPositions[base + 4] = rocket.position.y;
          this._rocketPositions[base + 5] = rocket.position.z;
          this._rocketColors[base + 3] = 1.0;
          this._rocketColors[base + 4] = 0.95;
          this._rocketColors[base + 5] = 0.78;
          rCount += 1;
        }
      }
      this._tracerLines.geometry.setDrawRange(0, tCount * 2);
      if (tCount > 0) {
        this._tracerLines.geometry.attributes.position.needsUpdate = true;
        this._tracerLines.geometry.attributes.color.needsUpdate = true;
      }
      if (this._rocketLines && this._rocketPositions && this._rocketColors) {
        this._rocketLines.geometry.setDrawRange(0, rCount * 2);
        if (rCount > 0) {
          this._rocketLines.geometry.attributes.position.needsUpdate = true;
          this._rocketLines.geometry.attributes.color.needsUpdate = true;
        }
      }
    }

    // Sync M134 minigun firing sound from nearest firing helicopter
    const camPos = sim?.camera?.position ?? lead?.position ?? null;
    let nearestGunDist = Infinity;
    for (const unit of this.combatSim.units) {
      if (!unit.alive || !unit.cannon?.firing) continue;
      const dist = camPos?.distanceTo ? camPos.distanceTo(unit.position) : 0;
      if (dist < nearestGunDist) nearestGunDist = dist;
    }
    const anyGunFiring = Number.isFinite(nearestGunDist) && nearestGunDist < 650;
    if (anyGunFiring) {
      this._audioGunActive = true;
      if (sim?.audioCoordinator?.syncGunAudio) sim.audioCoordinator.syncGunAudio(true, nearestGunDist);
      else sim?.audio?.startGunFire?.(nearestGunDist);
    } else if (this._audioGunActive) {
      this._stopWeaponAudio();
    }

    this._hitAudioCooldown = Math.max(0, (this._hitAudioCooldown ?? 0) - dt);

    // Spawn explosion bursts and combat audio on rocket launches, hits, kills, and crashes.
    // ExplosionSystem.spawnExplosion expects { point, type, speedKnots } as its first arg!
    for (const ev of events) {
      const dist = (camPos?.distanceTo && ev.position) ? camPos.distanceTo(ev.position) : 0;
      if (ev.type === 'rocketLaunch') {
        sim?.audio?.playMissileLaunch?.(dist);
      } else if (ev.type === 'hit' && this._hitAudioCooldown <= 0) {
        this._hitAudioCooldown = HIT_AUDIO_COOLDOWN_SEC;
        sim?.audio?.playBulletHit?.(dist, { isPlayer: ev.targetId === lead?.id });
      } else if (ev.type === 'kill' || ev.type === 'rocketImpact' || ev.type === 'wreckImpact') {
        const isBig = ev.type === 'kill' || ev.type === 'wreckImpact';
        sim?.audio?.playRemoteExplosion?.(dist, false, { isBomb: ev.type === 'wreckImpact' });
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
