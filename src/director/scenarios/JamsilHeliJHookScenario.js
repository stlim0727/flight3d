import { HelicopterPhysics } from '@stlim0727/flightsim-core';
import { HelicopterManeuverPilot } from '../../pilot/HelicopterManeuverPilot.js';
import { buildHelicopterObservation, validateHelicopterCommand } from '../../pilot/HelicopterObservation.js';
import { clearFlightCrashState } from '../../core/flightSessionState.js';
import { JAMSIL_HELI_ORIGIN } from './JamsilHeliDemoScenario.js';

/**
 * MD 500 helicopter-specific maneuver demo (J-hook landing showcase).
 *
 * Flown exclusively by `HelicopterManeuverPilot` through 4-axis manual inputs
 * ({ collective, elevator, aileron, rudder }) with zero omniscient augmentation:
 *   - `yawAssist = false` (pure manual anti-torque pedal control)
 *   - Frozen, FOV/range/noise-limited observations via `buildHelicopterObservation()`
 *   - Human scan cadence + reaction latency via `HumanPilotLoop`
 *   - Adaptive hover-collective & pedal-trim learning (no `hoverCollectiveEst`)
 *
 * Maneuver sequence:
 *   1. Vertical liftoff to out-of-ground-effect hover
 *   2. Spot-hover 180° pedal turn (decoupled yaw authority)
 *   3. Lateral hover slide while keeping nose locked north
 *   4. Low-level acceleration dash past ETL
 *   5. Quick-stop flare (rapid deceleration without ballooning)
 *   6. Offset low-level J-hook inbound run
 *   7. High-bank J-hook break turn sweeping into final
 *   8. Deceleration flare to low hover over the pad
 *   9. Gentle IGE vertical touchdown and collective idle
 */

/**
 * Build the J-hook maneuver waypoint sequence relative to spawn pad (x0, z0)
 * and local ground elevation gY0.
 */
export function buildJHookWaypoints(x0 = 0, z0 = 0, gY0 = 0) {
  return [
    // 1. Vertical liftoff to hover
    {
      id: 'liftoff',
      stage: 'LIFTOFF',
      x: x0,
      z: z0,
      altM: gY0 + 14,
      speedMps: 4,
      maxTiltDeg: 10,
      maxClimbMps: 5.5,
      holdYawRad: 0,
      acceptDistM: 10,
      acceptAltM: 3.5,
    },
    // 2. Spot-hover 180° anti-torque pedal turn (nose rotates 0 -> PI while holding spot)
    {
      id: 'pedal-turn-180',
      stage: 'PEDAL_TURN',
      x: x0,
      z: z0,
      altM: gY0 + 14,
      speedMps: 4,
      maxTiltDeg: 12,
      maxYawRateRad: 1.15,
      holdYawRad: Math.PI,
      acceptDistM: 14,
      acceptAltM: 5,
      acceptYawRad: 0.22,
    },
    // 3. Decoupled lateral hover slide east while holding nose north (0 rad)
    {
      id: 'side-slide',
      stage: 'SIDE_SLIDE',
      x: x0 + 75,
      z: z0,
      altM: gY0 + 14,
      speedMps: 10,
      maxTiltDeg: 20,
      maxYawRateRad: 1.35,
      holdYawRad: 0,
      acceptDistM: 14,
      acceptAltM: 5,
    },
    // 4. Low-level ETL acceleration dash west-northwest
    {
      id: 'dash',
      stage: 'DASH',
      x: x0 - 240,
      z: z0 - 110,
      altM: gY0 + 24,
      speedMps: 29,
      maxTiltDeg: 34,
      velToTilt: 0.056,
      acceptDistM: 42,
    },
    // 5. Helicopter quick-stop flare: bleed speed rapidly without ballooning
    {
      id: 'quick-stop',
      stage: 'QUICK_STOP',
      x: x0 - 320,
      z: z0 - 140,
      altM: gY0 + 22,
      speedMps: 14,
      maxTiltDeg: 34,
      decelGain: 0.42,
      flareBiasDeg: 5,
      acceptDistM: 35,
      acceptMaxSpeedMps: 7.5,
    },
    // 6. Fast offset inbound run past the pad (keeps LZ in canopy view)
    {
      id: 'jhook-entry',
      stage: 'JHOOK_ENTRY',
      x: x0 - 30,
      z: z0 + 135,
      altM: gY0 + 28,
      speedMps: 27,
      maxTiltDeg: 34,
      decelGain: 0.85,
      acceptDistM: 45,
    },
    // 7a. Steep banked J-hook break turn curving right/north around the LZ
    {
      id: 'jhook-apex',
      stage: 'JHOOK_TURN',
      x: x0 + 115,
      z: z0 + 68,
      altM: gY0 + 20,
      speedMps: 21,
      maxTiltDeg: 42,
      decelGain: 0.8,
      acceptDistM: 38,
    },
    // 7b. J-hook rollout into short final on the pad axis (westbound)
    {
      id: 'jhook-rollout',
      stage: 'JHOOK_TURN',
      x: x0 + 52,
      z: z0 + 6,
      altM: gY0 + 11,
      speedMps: 11,
      maxTiltDeg: 34,
      decelGain: 0.55,
      flareBiasDeg: 4,
      acceptDistM: 22,
    },
    // 8. Stabilized flare-to-hover directly over the flat pad
    {
      id: 'flare-hover',
      stage: 'FLARE_HOVER',
      x: x0,
      z: z0,
      altM: gY0 + 5.5,
      speedMps: 12,
      maxTiltDeg: 22,
      maxSinkMps: 3.0,
      decelGain: 0.45,
      holdYawRad: Math.PI / 2,
      acceptDistM: 9,
      acceptAltM: 3.0,
      acceptMaxSpeedMps: 3.8,
    },
    // 9. Gentle IGE vertical touchdown onto skids and collective idle
    {
      id: 'touchdown',
      stage: 'LANDING',
      x: x0,
      z: z0,
      altM: gY0 + 0.5,
      speedMps: 4,
      maxTiltDeg: 9,
      maxSinkMps: 1.5,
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
    SIDE_SLIDE: 3,
    DASH: 4,
    QUICK_STOP: 5,
    JHOOK_ENTRY: 6,
    JHOOK_TURN: 7,
    FLARE_HOVER: 8,
    LANDING: 9,
    COMPLETED: 10,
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
        '보조 없는 숙련 파일럿 AI가 페달 턴, 횡이동, 퀵스톱, 급선회 J-Hook 착륙을 수행합니다.',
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
   * Accepts either (telemetry, dt) for pure Node tests or (dt) when called
   * by DemoFlightDirector.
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

    // Strict outer harness boundary: frozen, FOV/range/noise-limited observation only.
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
