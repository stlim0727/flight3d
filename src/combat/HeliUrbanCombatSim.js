import * as THREE from 'three';
import { HelicopterPhysics } from '../physics/HelicopterPhysics.js';
import { buildHelicopterObservation } from '../pilot/HelicopterObservation.js';
import { HelicopterCombatPilot } from '../pilot/HelicopterCombatPilot.js';
import { VulcanCannon, buildGunSpec } from '../weapons/VulcanCannon.js';
import { RocketPodSystem, HYDRA70_SPEC, pointInsideBuilding, segmentHitsBuilding } from '../weapons/RocketPodSystem.js';
import { MD500_WEAPONS } from '../config/md500Config.js';

const MD500_GUN_SPEC = buildGunSpec(MD500_WEAPONS.guns);
const HOSTILE_FOV_HALF_RAD = (130 * Math.PI) / 180;
const HOSTILE_VISUAL_RANGE_M = 750;
const HOSTILE_AUDIO_PROXIMITY_M = 28;
const UNDER_FIRE_REACTION_SEC = 0.28;

function hashNoise(seed, key, tick) {
  let h = 2166136261;
  const s = `${seed}:${key}:${tick}`;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  }
  return (((h ^ (h >>> 16)) >>> 0) / 4294967296) * 2 - 1;
}

function forwardXZFromQuat(q) {
  const [x, y, z, w] = q;
  const fx = -2 * (x * z + w * y);
  const fz = -(1 - 2 * (x * x + y * y));
  const len = Math.hypot(fx, fz) || 1;
  return [fx / len, fz / len];
}

/** Check clear line of sight between two 3D points against urban buildings. */
export function hasUrbanLineOfSight(posA, posB, buildings) {
  if (!Array.isArray(buildings) || buildings.length === 0) return true;
  const p0 = { x: posA[0], y: posA[1], z: posA[2] };
  const p1 = { x: posB[0], y: posB[1], z: posB[2] };
  return !segmentHitsBuilding(p0, p1, buildings, 0.2);
}

/**
 * Build a deterministic urban canyon skyscraper grid for MD 500 dogfighting.
 * Used in headless tests and as a guaranteed urban skyline if vector tiles
 * haven't finished streaming yet.
 */
export function buildUrbanCombatArena(x0 = 0, z0 = 0, gY0 = 0) {
  const buildings = [];
  const offsets = [
    // Inner high-rise canyon corridor with wide navigable gaps (~55-75 m)
    [-95, -90, 32, 34, 88],
    [95, -90, 34, 30, 96],
    [-95, 90, 30, 36, 78],
    [95, 90, 36, 32, 84],
    [0, -145, 38, 28, 108],
    [0, 145, 36, 30, 92],
    [-195, 0, 36, 40, 118],
    [195, 0, 38, 36, 104],
    [-195, -180, 42, 38, 86],
    [195, -180, 38, 42, 112],
    [-195, 180, 40, 36, 74],
    [195, 180, 36, 40, 95],
  ];
  for (const [dx, dz, w, d, h] of offsets) {
    buildings.push({ x: x0 + dx, z: z0 + dz, width: w, depth: d, height: h, baseY: gY0 });
  }
  return buildings;
}

/**
 * Pure, DOM/WebGL-independent simulation for MD 500 vs MD 500 urban air combat
 * between skyscrapers. Every AI combatant flies real HelicopterPhysics and fires
 * real M134 twin miniguns + M260 Hydra 70 rocket pods through LOS-checked cover.
 */
export class HeliUrbanCombatSim {
  constructor({
    origin = { x: 0, z: 0, groundY: 0 },
    terrainHeight = null,
    buildings = null,
    includeLeadAi = true,
  } = {}) {
    this.origin = { x: origin.x ?? 0, z: origin.z ?? 0, groundY: origin.groundY ?? 0 };
    this.terrainHeight = typeof terrainHeight === 'function' ? terrainHeight : () => this.origin.groundY;
    this.defaultBuildings = Array.isArray(buildings) && buildings.length > 0
      ? buildings
      : buildUrbanCombatArena(this.origin.x, this.origin.z, this.origin.groundY);
    this.includeLeadAi = includeLeadAi;
    this.units = [];
    this.events = [];
    this.elapsed = 0;
    this.tick = 0;
    this.alphaKills = 0;
    this.redKills = 0;
    this._tmpQuat = new THREE.Quaternion();
    this._tmpPos = new THREE.Vector3();
    this._tmpVel = new THREE.Vector3();
  }

  /**
   * Initialize a 2v2 MD 500 urban canyon dogfight around (x0, z0, gY0).
   */
  spawnDefaultSquadrons(x0 = this.origin.x, z0 = this.origin.z, gY0 = this.origin.groundY) {
    this.origin = { x: x0, z: z0, groundY: gY0 };
    this.units = [];
    this.events = [];
    this.elapsed = 0;
    this.tick = 0;
    this.alphaKills = 0;
    this.redKills = 0;

    const specs = [
      // Alpha flight (blue) — south side facing north (-Z)
      { id: 'ALPHA-1', callsign: 'ALPHA 1', faction: 'friendly', x: x0 - 24, y: gY0 + 42, z: z0 + 58, headingRad: 0, flankSign: 1, isLead: true },
      { id: 'ALPHA-2', callsign: 'ALPHA 2', faction: 'friendly', x: x0 + 28, y: gY0 + 48, z: z0 + 68, headingRad: 0.12, flankSign: -1, isLead: false },
      // Red flight (hostile) — north side facing south (+Z)
      { id: 'RED-1', callsign: 'RED 1', faction: 'hostile', x: x0 + 22, y: gY0 + 46, z: z0 - 62, headingRad: Math.PI, flankSign: 1, isLead: false },
      { id: 'RED-2', callsign: 'RED 2', faction: 'hostile', x: x0 - 30, y: gY0 + 54, z: z0 - 72, headingRad: Math.PI - 0.12, flankSign: -1, isLead: false },
    ];

    for (const s of specs) {
      const physics = new HelicopterPhysics();
      physics.reset({ x: s.x, y: s.y, z: s.z, headingRad: s.headingRad, engineOn: true });
      // Start airborne in forward tactical cruise between the towers
      const vx = -Math.sin(s.headingRad) * 14;
      const vz = -Math.cos(s.headingRad) * 14;
      physics.velocity = [vx, 0, vz];
      physics.yawAssist = true;

      const unit = {
        id: s.id,
        callsign: s.callsign,
        faction: s.faction,
        hostile: s.faction === 'hostile',
        isLead: s.isLead,
        physics,
        pilot: new HelicopterCombatPilot({
          arenaCenter: { x: x0, z: z0, altM: gY0 + 50 },
          flankSign: s.flankSign,
        }),
        cannon: new VulcanCannon(MD500_GUN_SPEC),
        rockets: new RocketPodSystem(HYDRA70_SPEC),
        position: new THREE.Vector3(s.x, s.y, s.z),
        velocity: new THREE.Vector3(vx, 0, vz),
        quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.headingRad),
        alive: true,
        damage: 0,
        kills: 0,
        hitsLanded: 0,
        destroyedReason: null,
        lastMode: 'SEARCH',
        lastFireGun: false,
        lastFireRocket: false,
        lastControls: { collective: 0.52, elevator: 0, aileron: 0, rudder: 0 },
      };
      this.units.push(unit);
    }
    return this.units;
  }

  /**
   * Shift arena ground elevation and all live unit altitudes when streamed DEM
   * arrives (e.g. flat placeholder 0 m -> Seoul Jamsil ~22 m MSL).
   */
  reanchorGroundElevation(newGroundY) {
    if (!Number.isFinite(newGroundY)) return 0;
    const deltaY = newGroundY - (this.origin.groundY ?? 0);
    if (Math.abs(deltaY) < 1.5) return 0;
    this.origin.groundY = newGroundY;
    for (const unit of this.units) {
      if (!unit.alive) continue;
      unit.position.y += deltaY;
      unit.physics.position[1] += deltaY;
      if (unit.pilot?.arenaCenter) {
        unit.pilot.arenaCenter.altM += deltaY;
      }
    }
    return deltaY;
  }

  getLeadUnit() {
    const current = this.units.find((u) => u.isLead);
    if (current?.alive) return current;
    // Automatically promote a surviving unit so the demo camera never freezes on a downed airframe
    const next = this.units.find((u) => u.alive && u.faction === 'friendly')
      ?? this.units.find((u) => u.alive)
      ?? current
      ?? this.units[0]
      ?? null;
    if (next && next !== current) {
      if (current) current.isLead = false;
      next.isLead = true;
    }
    return next;
  }

  getAliveByFaction(faction) {
    return this.units.filter((u) => u.alive && u.faction === faction);
  }

  isFinished() {
    const alphaAlive = this.getAliveByFaction('friendly').length;
    const redAlive = this.getAliveByFaction('hostile').length;
    return this.units.length > 0 && (alphaAlive === 0 || redAlive === 0);
  }

  _applyDamage(attacker, target, amount, reason, position) {
    if (!target || !target.alive) return;
    target.damage = Math.min(1, target.damage + amount);
    // Human-like delayed perception of incoming fire instead of instant omniscience
    if (target.pendingUnderFireAt == null || this.elapsed + UNDER_FIRE_REACTION_SEC < target.pendingUnderFireAt) {
      target.pendingUnderFireAt = this.elapsed + UNDER_FIRE_REACTION_SEC;
    }
    if (attacker) attacker.hitsLanded += 1;
    if (target.damage >= 1) {
      target.alive = false;
      target.destroyedReason = reason;
      target.wreckImpacted = false;
      // Cut power/rotor immediately and impart asymmetric spin so the wreck tumbles down
      target.physics.engineOn = false;
      target.physics.rotorOmega = 0;
      target.physics.torquePct = 0;
      target.physics.angularVelocity = [
        (target.physics.angularVelocity?.[0] ?? 0) + 1.4,
        (target.physics.angularVelocity?.[1] ?? 0) + 2.8,
        (target.physics.angularVelocity?.[2] ?? 0) + 1.8,
      ];
      target.lastFireGun = false;
      target.lastFireRocket = false;
      if (attacker && attacker.faction !== target.faction) {
        attacker.kills += 1;
        if (target.faction === 'hostile') this.alphaKills += 1;
        else this.redKills += 1;
      }
      this.events.push({
        type: 'kill',
        reason,
        killerId: attacker?.id ?? null,
        targetId: target.id,
        targetCallsign: target.callsign,
        targetFaction: target.faction,
        position: position ? position.clone() : target.position.clone(),
        time: this.elapsed,
      });
    } else {
      this.events.push({
        type: 'hit',
        reason,
        attackerId: attacker?.id ?? null,
        targetId: target.id,
        damage: amount,
        totalDamage: target.damage,
        position: position ? position.clone() : target.position.clone(),
        time: this.elapsed,
      });
    }
  }

  /**
   * Advance the entire urban dogfight by `dt` seconds.
   * @param {number} dt
   * @param {Array<object>|null} liveBuildings - Optional streamed city buildings
   * @param {object|null} externalLead - Optional external player pose { position, velocity, quaternion }
   */
  step(dt, liveBuildings = null, externalLead = null) {
    const stepDt = Math.min(Math.max(dt, 0), 0.05);
    if (stepDt <= 0) return [];
    this.elapsed += stepDt;
    this.tick += 1;
    this.events.length = 0;

    const buildings = (Array.isArray(liveBuildings) && liveBuildings.length > 0)
      ? liveBuildings
      : this.defaultBuildings;

    // 1. Update each combatant's AI pilot and real HelicopterPhysics
    for (const unit of this.units) {
      if (!unit.alive) {
        // Keep stepping unpowered gravity/tumble physics so downed MD 500s fall and crash
        unit.physics.engineOn = false;
        unit.physics.rotorOmega = 0;
        unit.physics.torquePct = 0;
        const post = unit.physics.step(stepDt, {
          collective: 0,
          elevator: 0,
          aileron: 0,
          rudder: 0,
        }, this.terrainHeight);
        unit.position.set(post.position[0], post.position[1], post.position[2]);
        unit.velocity.set(post.velocity[0], post.velocity[1], post.velocity[2]);
        unit.quaternion.set(post.quaternion[0], post.quaternion[1], post.quaternion[2], post.quaternion[3]);
        if (post.onGround && !unit.wreckImpacted) {
          unit.wreckImpacted = true;
          this.events.push({
            type: 'wreckImpact',
            targetId: unit.id,
            position: unit.position.clone(),
            time: this.elapsed,
          });
        }
        continue;
      }

      if (unit.isLead && externalLead && !this.includeLeadAi) {
        unit.position.copy(externalLead.position);
        unit.velocity.copy(externalLead.velocity);
        unit.quaternion.copy(externalLead.quaternion);
        continue;
      }

      const gY = this.terrainHeight(unit.position.x, unit.position.z);
      const telemetry = unit.physics.getTelemetry();
      telemetry.agl = Math.max(0, telemetry.position[1] - gY);

      // Deliver delayed under-fire notification once human reaction time elapses
      if (unit.pendingUnderFireAt != null && this.elapsed >= unit.pendingUnderFireAt) {
        unit.pendingUnderFireAt = null;
        unit.pilot?.notifyUnderFire?.();
      }

      // Strict outer-harness FOV/range/LOS observation for buildings (with sensor noise ON)
      const obs = buildHelicopterObservation(telemetry, buildings, {
        tick: this.tick,
        seed: unit.id,
        noiseEnabled: true,
      });

      // Strict human-like hostile perception:
      //   - Forward canopy FOV (±95°), or close rotor-sound proximity (<= 28 m)
      //   - Urban visual range (<= 380 m)
      //   - Building LOS occlusion (no seeing through skyscrapers)
      //   - Range-proportional position noise, NO true velocity leaked
      const [fx, fz] = forwardXZFromQuat(telemetry.quaternion);
      const cosHalfFov = Math.cos(HOSTILE_FOV_HALF_RAD);
      const visibleHostiles = [];
      for (const other of this.units) {
        if (!other.alive || other.faction === unit.faction) continue;
        const dx = other.position.x - unit.position.x;
        const dy = other.position.y - unit.position.y;
        const dz = other.position.z - unit.position.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist > HOSTILE_VISUAL_RANGE_M) continue;
        if (dist > HOSTILE_AUDIO_PROXIMITY_M) {
          const hLen = Math.hypot(dx, dz) || 1;
          const dot = (dx * fx + dz * fz) / hLen;
          if (dot < cosHalfFov) continue;
        }
        if (!hasUrbanLineOfSight(telemetry.position, [other.position.x, other.position.y, other.position.z], buildings)) {
          continue;
        }
        const posNoise = Math.max(0.8, dist * 0.025);
        const [ofx, ofz] = forwardXZFromQuat([
          other.quaternion.x, other.quaternion.y, other.quaternion.z, other.quaternion.w,
        ]);
        visibleHostiles.push({
          id: other.id,
          alive: true,
          position: [
            other.position.x + hashNoise(unit.id, `${other.id}:px`, this.tick) * posNoise,
            other.position.y + hashNoise(unit.id, `${other.id}:py`, this.tick) * (posNoise * 0.5),
            other.position.z + hashNoise(unit.id, `${other.id}:pz`, this.tick) * posNoise,
          ],
          // Rough visual heading aspect estimate (nose direction with slight angle noise)
          facingXZ: [
            ofx + hashNoise(unit.id, `${other.id}:fx`, this.tick) * 0.08,
            ofz + hashNoise(unit.id, `${other.id}:fz`, this.tick) * 0.08,
          ],
        });
      }

      const cmd = unit.pilot.computeControls(obs, visibleHostiles, {
        gunRounds: unit.cannon.rounds,
        rocketsRemaining: unit.rockets.remaining,
        damaged: unit.damage > 0.5,
      }, stepDt);

      unit.lastMode = cmd.mode;
      unit.lastFireGun = cmd.fireGun;
      unit.lastFireRocket = cmd.fireRocket;
      unit.lastControls = cmd;

      unit.physics.step(stepDt, {
        collective: cmd.collective,
        elevator: cmd.elevator,
        aileron: cmd.aileron,
        rudder: cmd.rudder,
      }, this.terrainHeight);

      const post = unit.physics.getTelemetry();
      unit.position.set(post.position[0], post.position[1], post.position[2]);
      unit.velocity.set(post.velocity[0], post.velocity[1], post.velocity[2]);
      unit.quaternion.set(post.quaternion[0], post.quaternion[1], post.quaternion[2], post.quaternion[3]);

      // Building collision check for helicopter rotor disc / fuselage
      for (const b of buildings) {
        if (pointInsideBuilding(unit.position.x, unit.position.y, unit.position.z, b, 3.2)) {
          // Bounce gently or register rotor strike depending on speed
          const spd = unit.velocity.length();
          if (spd > 18) {
            this._applyDamage(null, unit, 1.0, 'building_crash', unit.position);
          } else {
            const dx = unit.position.x - b.x;
            const dz = unit.position.z - b.z;
            const d = Math.hypot(dx, dz) || 1;
            unit.physics.position[0] += (dx / d) * 2.5;
            unit.physics.position[2] += (dz / d) * 2.5;
            unit.physics.velocity[0] = (dx / d) * 4.0;
            unit.physics.velocity[2] = (dz / d) * 4.0;
            this._applyDamage(null, unit, 0.25, 'building_graze', unit.position);
          }
          break;
        }
      }
    }

    // 2. Step M134 twin miniguns & M260 Hydra 70 rockets for every unit
    for (const unit of this.units) {
      const hostiles = this.units.filter((o) => o.alive && o.faction !== unit.faction);

      // M134 minigun trigger + fixed-step ballistic update
      unit.cannon.setTrigger(unit.alive && unit.lastFireGun);
      const gunEvents = unit.cannon.update(stepDt, {
        active: true,
        onGround: false,
        position: unit.position,
        velocity: unit.velocity,
        quaternion: unit.quaternion,
        terrainHeight: this.terrainHeight,
      }, hostiles, { includeFriendly: false });

      // Remove bullets that hit urban buildings (hard cover!)
      for (let i = unit.cannon.bullets.length - 1; i >= 0; i--) {
        const b = unit.cannon.bullets[i];
        if (segmentHitsBuilding(b.prevPosition, b.position, buildings, 0.1)) {
          b.alive = false;
          unit.cannon.bullets.splice(i, 1);
        }
      }

      for (const ev of gunEvents) {
        if (ev.type === 'bulletHit' && ev.target?.alive) {
          this._applyDamage(unit, ev.target, ev.damage ?? 0.08, 'minigun', ev.position);
        }
      }

      // M260 Hydra 70 rocket launch + ballistic update
      if (unit.alive && unit.lastFireRocket) {
        const launched = unit.rockets.fire({
          position: unit.position,
          velocity: unit.velocity,
          quaternion: unit.quaternion,
          ownerId: unit.id,
          faction: unit.faction,
        });
        if (launched) {
          this.events.push({
            type: 'rocketLaunch',
            ownerId: unit.id,
            position: launched.position.clone(),
            time: this.elapsed,
          });
        }
      }

      const rocketEvents = unit.rockets.update(stepDt, {
        targets: hostiles,
        buildings,
        terrainHeight: this.terrainHeight,
      });
      for (const ev of rocketEvents) {
        if (ev.type === 'rocketImpact') {
          this.events.push({ ...ev, time: this.elapsed });
        } else if (ev.type === 'rocketHit' && ev.target?.alive) {
          this._applyDamage(unit, ev.target, ev.damage, 'hydra70', ev.position);
        }
      }
    }

    return this.events;
  }
}
