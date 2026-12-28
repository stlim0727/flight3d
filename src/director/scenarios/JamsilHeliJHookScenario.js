import { HelicopterPhysics } from '@stlim0727/flightsim-core';
import { HelicopterManeuverPilot } from '../../pilot/HelicopterManeuverPilot.js';
import { buildHelicopterObservation, validateHelicopterCommand } from '../../pilot/HelicopterObservation.js';
import { clearFlightCrashState } from '../../core/flightSessionState.js';

/**
 * Brief, punchy MD 500 helicopter-specific maneuver demo (J-hook landing).
 *
 * Flown exclusively by `HelicopterManeuverPilot` through 4-axis manual inputs
 * ({ collective, elevator, aileron, rudder }) with zero omniscient augmentation:
 *   - `yawAssist = false` (pure manual anti-torque pedal control)
 *   - Frozen, FOV/range/noise-limited observations via `buildHelicopterObservation()`
 *   - Human scan cadence + reaction latency via `HumanPilotLoop`
 *   - Adaptive hover-collective & pedal-trim learning (no `hoverCollectiveEst`)
 *
 * Compact ~35-42 s maneuver sequence over open Jamsil airspace:
 *   1. Vertical liftoff to clear low-rise roofs
 *   2. Crisp 180° manual hover pedal turn
 *   3. Fast low-level ETL dash out (offset past the LZ)
 *   4. Steep banked J-hook break turn & flare back onto final
 *   5. Soft IGE vertical touchdown and collective idle
 */
export const JHOOK_HELI_ORIGIN = Object.freeze({
  airport: 'incheon',
  latitude: 37.50854,
  longitude: 127.13926,
  labelKo: '서울 잠실 오픈 패드',
  labelEn: 'Seoul · Jamsil Open Pad',
});

/**
 * Build the compact J-hook maneuver waypoint sequence relative to spawn pad
 * (x0, z0) and local ground elevation gY0.
 */
export function buildJHookWaypoints(x0 = 0, z0 = 0, gY0 = 0) {
  return [
    // 1. Crisp vertical liftoff to clear low-rise rooftops
    {
      id: 'liftoff',
      stage: 'LIFTOFF',
      x: x0,
      z: z0,
      altM: gY0 + 24,
      speedMps: 4,
      maxTiltDeg: 10,
      maxClimbMps: 6.5,
      holdYawRad: 0,
      acceptDistM: 12,
      acceptAltM: 4.0,
    },
    // 2. Spot-hover 180° manual anti-torque pedal turn
    {
      id: 'pedal-turn-180',
      stage: 'PEDAL_TURN',
      x: x0,
      z: z0,
      altM: gY0 + 24,
      speedMps: 4,
      maxTiltDeg: 12,
      maxYawRateRad: 1.35,
      holdYawRad: Math.PI,
      acceptDistM: 18,
      acceptAltM: 6.0,
      acceptYawRad: 0.25,
    },
    // 3. Fast low-level ETL dash south-west (offset so the LZ stays in canopy sight)
    {
      id: 'dash',
      stage: 'DASH',
      x: x0 - 135,
      z: z0 + 82,
      altM: gY0 + 26,
      speedMps: 25,
      maxTiltDeg: 34,
      velToTilt: 0.056,
      decelGain: 0.9,
      acceptDistM: 42,
    },
    // 4a. Steep banked J-hook apex sweeping east/north around the outside of the LZ
    {
      id: 'jhook-apex',
      stage: 'JHOOK_TURN',
      x: x0 + 88,
      z: z0 + 72,
      altM: gY0 + 20,
      speedMps: 21,
      maxTiltDeg: 42,
      decelGain: 0.85,
      acceptDistM: 38,
    },
    // 4b. J-hook rollout into short final on the pad axis (westbound, flaring)
    {
      id: 'jhook-rollout',
      stage: 'JHOOK_TURN',
      x: x0 + 44,
      z: z0 + 4,
      altM: gY0 + 11,
      speedMps: 10,
      maxTiltDeg: 34,
      decelGain: 0.55,
      flareBiasDeg: 4,
      acceptDistM: 22,
    },
    // 5a. Stabilized flare-to-hover directly over the flat pad (level before settle)
    {
      id: 'flare-hover',
      stage: 'LANDING',
      x: x0,
      z: z0,
      altM: gY0 + 5.0,
      speedMps: 10,
      maxTiltDeg: 18,
      maxSinkMps: 2.5,
      decelGain: 0.45,
      holdYawRad: Math.PI / 2,
      acceptDistM: 8,
      acceptAltM: 2.5,
      acceptMaxSpeedMps: 2.2,
    },
    // 5b. Gentle level IGE vertical touchdown onto skids (protects tail rotor!)
    {
      id: 'touchdown',
      stage: 'LANDING',
      x: x0,
      z: z0,
      altM: gY0 + 0.4,
      speedMps: 1.5,
      maxTiltDeg: 4.0,
      maxSinkMps: 1.1,
      holdYawRad: Math.PI / 2,
      acceptDistM: 12,
      requireGround: true,
    },
  ];
}

function wrapAngleRad(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

function yawFromQuat(q) {
  const [x, y, z, w] = q;
  return Math.atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y));
}

export class JamsilHeliJHookScenario {
  static STAGES = Object.freeze({
    IDLE: 0,
    LIFTOFF: 1,
    PEDAL_TURN: 2,
    DASH: 3,
    JHOOK_TURN: 4,
    LANDING: 5,
    COMPLETED: 6,
  });

  constructor(director = null) {
    this.director = director;
    this.pilot = new HelicopterManeuverPilot();
    this.waypoints = [];
    this.index = 0;
    this.stage = 'IDLE';
    this.completed = false;
    this.result = { status: 'pending', airborne: false };
    this._obsTick = 0;
    this._padGroundY = 0;
  }

  enterStage(newStage) {
    const { STAGES } = JamsilHeliJHookScenario;
    if (newStage === STAGES.LIFTOFF) {
      this.start();
      this.director?.updateBanner?.(
        'MD 500 · J-Hook 착륙 데모',
        '보조 없는 숙련 파일럿 AI가 페달 턴과 급선회 J-Hook 착륙을 수행합니다.',
      );
      return;
    }
    const name = Object.entries(STAGES).find(([, v]) => v === newStage)?.[0];
    if (name) this.stage = name;
  }

  start(x0 = 0, z0 = 0, gY0 = 0) {
    const sim = this.director?.sim;
    const isDirectorStart = arguments.length === 0;
    if (isDirectorStart && sim) {
      if (sim.world?.setCustomOrigin) {
        sim.world.setCustomOrigin(
          { latitude: JHOOK_HELI_ORIGIN.latitude, longitude: JHOOK_HELI_ORIGIN.longitude },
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
    if (sim) {
      if (!sim.helicopterPhysics) {
        sim.helicopterPhysics = new HelicopterPhysics();
      }
      // Disable omniscient pedal trim assist so the pilot flies pure manual anti-torque.
      sim.helicopterPhysics.yawAssist = false;
      const skidY = sim.helicopterPhysics.specs?.skidBottomY ?? -1.378;
      const startY = gY0 - skidY + 0.05;
      sim.helicopterPhysics.reset({ x: x0, y: startY, z: z0, headingRad: 0, engineOn: true });
      sim.position?.set?.(x0, startY, z0);
      sim.linearVelocity?.set?.(0, 0, 0);
      sim.quaternion?.set?.(0, 0, 0, 1);
      sim.angularVelocity?.set?.(0, 0, 0);
      sim._prevHeliGroundY = gY0;
      clearFlightCrashState(sim);
      if (sim.telemetry) {
        sim.telemetry.onGround = true;
        sim.telemetry.agl = 0.05;
        sim.telemetry.radioAltFt = 0.16;
      }
    }
    this._obsTick = 0;
    this._padGroundY = gY0;
    this.pilot.reset();
    this.waypoints = buildJHookWaypoints(x0, z0, gY0);
    this.index = 0;
    this.stage = this.waypoints[0].stage;
    this.completed = false;
    this.result = { status: 'pending', airborne: false };
  }

  stop() {
    const sim = this.director?.sim;
    if (sim?.controls) {
      sim.controls.virtualElevator = null;
      sim.controls.virtualAileron = null;
      sim.controls.virtualRudder = null;
    }
    this._obsTick = 0;
    this.pilot.reset();
    this.waypoints = [];
    this.index = 0;
    this.stage = 'IDLE';
    this.result = this.completed
      ? { status: 'completed', airborne: false }
      : { status: 'cancelled', airborne: Boolean(sim?.telemetry?.agl > 1) };
  }

  recordFailure(crashResult) {
    this.result = { status: 'failed', reason: crashResult?.reason ?? 'crash', airborne: false };
  }

  get currentWaypoint() {
    return this.waypoints[Math.min(this.index, this.waypoints.length - 1)] ?? null;
  }

  /**
   * Advance maneuver stage purely from achieved physics state and return
   * validated 4-axis pilot inputs.
   */
  update(telemetryOrDt, maybeDt = 1 / 60) {
    const isDirectorCall = typeof telemetryOrDt === 'number';
    const dt = isDirectorCall ? telemetryOrDt : maybeDt;
    const sim = this.director?.sim;
    const telemetry = isDirectorCall
      ? sim?.helicopterPhysics?.getTelemetry?.()
      : telemetryOrDt;
    if (!telemetry) return null;

    if (!this.waypoints.length) {
      this.start(telemetry.position[0], telemetry.position[2], telemetry.position[1] - telemetry.agl);
    } else if (isDirectorCall && this.stage === 'LIFTOFF' && sim) {
      const wp0 = this.waypoints[0];
      const liveGroundY = sim.currentTerrain?.getHeight?.(wp0.x, wp0.z)
        ?? sim.terrainProviderOverride?.getHeight?.(wp0.x, wp0.z);
      if (Number.isFinite(liveGroundY) && Math.abs(liveGroundY - (this._padGroundY ?? 0)) > 2.0) {
        const deltaY = liveGroundY - (this._padGroundY ?? 0);
        this._padGroundY = liveGroundY;
        this.waypoints = buildJHookWaypoints(wp0.x, wp0.z, liveGroundY);
        if (sim.position) sim.position.y += deltaY;
        if (sim.helicopterPhysics?.position) sim.helicopterPhysics.position[1] += deltaY;
        if (Number.isFinite(sim._prevHeliGroundY)) sim._prevHeliGroundY += deltaY;
      }
    }

    const wp = this.currentWaypoint;
    const [px, py, pz] = telemetry.position;
    const horizSpeed = Math.hypot(telemetry.velocity[0], telemetry.velocity[2]);
    const dist = Math.hypot(wp.x - px, wp.z - pz);
    const altErr = Math.abs(wp.altM - py);
    const yawErr = wp.acceptYawRad !== undefined && Number.isFinite(wp.holdYawRad)
      ? Math.abs(wrapAngleRad(wp.holdYawRad - yawFromQuat(telemetry.quaternion)))
      : 0;

    const reached = wp.requireGround
      ? Boolean(telemetry.onGround)
      : (
          dist <= (wp.acceptDistM ?? 25)
          && (wp.acceptAltM === undefined || altErr <= wp.acceptAltM)
          && (wp.acceptYawRad === undefined || yawErr <= wp.acceptYawRad)
          && (wp.acceptMaxSpeedMps === undefined || horizSpeed <= wp.acceptMaxSpeedMps)
        );

    if (reached) {
      if (this.index < this.waypoints.length - 1) {
        this.index += 1;
        const nextStage = this.waypoints[this.index].stage;
        if (nextStage !== this.stage) {
          this.stage = nextStage;
          if (isDirectorCall && this.director?.setStage) {
            const stageCode = JamsilHeliJHookScenario.STAGES[nextStage];
            if (stageCode !== undefined) this.director.setStage(stageCode);
          }
        }
      } else {
        this.completed = true;
        this.stage = 'COMPLETED';
        this.result = { status: 'completed', airborne: false };
        if (isDirectorCall && this.director) {
          this.director.setStage?.(JamsilHeliJHookScenario.STAGES.COMPLETED);
          this.director.stop?.();
          return null;
        }
      }
    }

    const foliageBuildings = sim?.foliage?.buildingData;
    const geoBuildings = sim?.currentTerrain?.geographicBuildingLayer?.getNearbyObstacles?.(px, pz, 230)
      ?? sim?.collisionDetector?.terrain?.geographicBuildingLayer?.getNearbyObstacles?.(px, pz, 230);
    let rawBuildings = null;
    if (Array.isArray(geoBuildings) && geoBuildings.length > 0) {
      rawBuildings = Array.isArray(foliageBuildings) && foliageBuildings.length > 0
        ? [...foliageBuildings, ...geoBuildings]
        : geoBuildings;
    } else {
      rawBuildings = foliageBuildings ?? telemetry.obstacles ?? null;
    }

    this._obsTick += 1;
    const observation = buildHelicopterObservation(telemetry, rawBuildings, {
      tick: this._obsTick,
      noiseEnabled: true,
      seed: 'md500-jhook',
    });
    const activeTarget = this.completed
      ? { ...wp, idleOnGround: true }
      : { ...this.currentWaypoint };
    const rawCtrl = this.pilot.computeControls(observation, activeTarget, dt);
    const checked = validateHelicopterCommand(rawCtrl);
    const ctrl = checked.ok
      ? checked.command
      : { collective: this.pilot.hoverEstimate, elevator: 0, aileron: 0, rudder: this.pilot.pedalTrim };

    if (isDirectorCall && sim?.controls) {
      sim.controls.throttle = ctrl.collective;
      sim.controls.virtualElevator = ctrl.elevator;
      sim.controls.virtualAileron = ctrl.aileron;
      sim.controls.virtualRudder = ctrl.rudder;
      if (telemetry.agl > 1.5) this.result.airborne = true;
    }
    return ctrl;
  }
}
