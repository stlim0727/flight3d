import { HelicopterPhysics } from '@stlim0727/flightsim-core';
import { HelicopterPilot } from '../../pilot/HelicopterPilot.js';
import { buildHelicopterObservation, validateHelicopterCommand } from '../../pilot/HelicopterObservation.js';
import { clearFlightCrashState } from '../../core/flightSessionState.js';

/**
 * Seoul Jamsil acrobatic helicopter demo (MD 500).
 *
 * Flown exclusively via HelicopterPilot closed-loop control inputs
 * ({ collective, elevator, aileron, rudder }) — zero scripted keyframes:
 *   1. Vertical liftoff from flat ground near Jamsil (Olympic Park / Lotte corridor)
 *   2. Fast transition through ETL into an acrobatic S-curve building weave
 *   3. High-bank 180° return turn
 *   4. Deceleration flare into hover over the original flat landing zone
 *   5. Controlled vertical touchdown and collective idle
 */

export const JAMSIL_HELI_ORIGIN = Object.freeze({
  airport: 'incheon',
  latitude: 37.5054,
  longitude: 127.1370,
  labelKo: '서울 잠실 평지',
  labelEn: 'Seoul · Jamsil Flat Pad',
});

/**
 * Build the Jamsil acrobatic waypoint sequence relative to the spawn pad (x0, z0)
 * and local ground elevation gY0.
 */
export function buildJamsilHeliWaypoints(x0 = 0, z0 = 0, gY0 = 0) {
  return [
    // Phase 1: vertical liftoff to clear ground effect into stable hover
    { id: 'liftoff', stage: 'LIFTOFF', x: x0, z: z0, altM: gY0 + 24, speedMps: 0, maxTiltDeg: 10, maxClimbMps: 6.5, acceptDistM: 12, acceptAltM: 5 },
    // Phase 2: nose-down ETL acceleration dash westbound toward Lotte corridor
    { id: 'dash-1', stage: 'DEPARTURE', x: x0 - 240, z: z0 - 110, altM: gY0 + 30, speedMps: 24, maxTiltDeg: 32, acceptDistM: 34 },
    // Phase 3: ultra-low acrobatic S-curve slalom carving between high-rise towers
    { id: 'weave-1', stage: 'WEAVE', x: x0 - 480, z: z0 - 15, altM: gY0 + 44, speedMps: 26, maxTiltDeg: 36, acceptDistM: 36 },
    { id: 'weave-2', stage: 'WEAVE', x: x0 - 740, z: z0 - 190, altM: gY0 + 26, speedMps: 28, maxTiltDeg: 38, acceptDistM: 36 },
    { id: 'weave-3', stage: 'WEAVE', x: x0 - 980, z: z0 - 30, altM: gY0 + 48, speedMps: 26, maxTiltDeg: 36, acceptDistM: 36 },
    // Phase 4: steep high-bank 180° return turn
    { id: 'return-turn', stage: 'CLIMB_TURN', x: x0 - 760, z: z0 + 165, altM: gY0 + 42, speedMps: 24, maxTiltDeg: 34, acceptDistM: 36 },
    { id: 'return-run', stage: 'APPROACH', x: x0 - 260, z: z0 + 65, altM: gY0 + 28, speedMps: 22, maxTiltDeg: 28, acceptDistM: 32 },
    // Phase 5: flare into low hover directly over the flat takeoff/landing pad
    { id: 'hover-pad', stage: 'APPROACH', x: x0, z: z0, altM: gY0 + 14, speedMps: 12, maxTiltDeg: 18, maxSinkMps: 3.5, acceptDistM: 8, acceptAltM: 4 },
    // Phase 6: vertical touchdown onto the flat pad and idle collective
    { id: 'touchdown', stage: 'LANDING', x: x0, z: z0, altM: gY0 + 1.0, speedMps: 0, maxTiltDeg: 8, maxSinkMps: 1.6, acceptDistM: 10, requireGround: true },
  ];
}

export class JamsilHeliDemoScenario {
  static STAGES = Object.freeze({
    IDLE: 0,
    LIFTOFF: 1,
    DEPARTURE: 2,
    WEAVE: 3,
    CLIMB_TURN: 4,
    APPROACH: 5,
    LANDING: 6,
    COMPLETED: 7,
  });

  constructor(director = null) {
    this.director = director;
    this.pilot = new HelicopterPilot();
    this.waypoints = [];
    this.index = 0;
    this.stage = 'IDLE';
    this.completed = false;
    this.result = { status: 'pending', airborne: false };
  }

  enterStage(newStage) {
    const { STAGES } = JamsilHeliDemoScenario;
    if (newStage === STAGES.LIFTOFF) {
      this.start();
      this.director?.updateBanner?.(
        'MD 500 · 잠실 아크로바틱 데모',
        '파일럿 AI가 평지에서 수직 이륙해 빌딩 사이를 아크로바틱으로 비행 후 착륙합니다.',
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
      // Stream actual Seoul Jamsil terrain/buildings centered at (0, 0) instead of Incheon Airport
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
        sim.helicopterPhysics.yawAssist = true;
      }
      const skidY = sim.helicopterPhysics.specs?.skidBottomY ?? -1.378;
      // Always start squarely on the flat ground (never inherit an airborne altitude)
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
    this.pilot.reset();
    this._padGroundY = gY0;
    this.waypoints = buildJamsilHeliWaypoints(x0, z0, gY0);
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
   * Advance waypoint logic purely from achieved helicopter physics state and
   * return 4-axis pilot control inputs.
   * Accepts either (telemetry, dt) for pure unit/simulation testing OR (dt)
   * when invoked directly by DemoFlightDirector.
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
      // Re-anchor waypoints when Jamsil DEM tile streams in (e.g. 0 m -> 22.5 m MSL)
      const wp0 = this.waypoints[0];
      const liveGroundY = sim.currentTerrain?.getHeight?.(wp0.x, wp0.z)
        ?? sim.terrainProviderOverride?.getHeight?.(wp0.x, wp0.z);
      if (Number.isFinite(liveGroundY) && Math.abs(liveGroundY - (this._padGroundY ?? 0)) > 2.0) {
        const deltaY = liveGroundY - (this._padGroundY ?? 0);
        this._padGroundY = liveGroundY;
        this.waypoints = buildJamsilHeliWaypoints(wp0.x, wp0.z, liveGroundY);
        if (sim.position) sim.position.y += deltaY;
        if (sim.helicopterPhysics?.position) sim.helicopterPhysics.position[1] += deltaY;
        if (Number.isFinite(sim._prevHeliGroundY)) sim._prevHeliGroundY += deltaY;
      }
    }
    const wp = this.currentWaypoint;
    const [px, py, pz] = telemetry.position;
    const dist = Math.hypot(wp.x - px, wp.z - pz);
    const altErr = Math.abs(wp.altM - py);

    const reached = wp.requireGround
      ? Boolean(telemetry.onGround)
      : dist <= (wp.acceptDistM ?? 25) && (wp.acceptAltM === undefined || altErr <= wp.acceptAltM);

    if (reached) {
      if (this.index < this.waypoints.length - 1) {
        this.index += 1;
        const nextStage = this.waypoints[this.index].stage;
        if (nextStage !== this.stage) {
          this.stage = nextStage;
          if (isDirectorCall && this.director?.setStage) {
            const stageCode = JamsilHeliDemoScenario.STAGES[nextStage];
            if (stageCode !== undefined) this.director.setStage(stageCode);
          }
        }
      } else {
        this.completed = true;
        this.stage = 'COMPLETED';
        this.result = { status: 'completed', airborne: false };
        if (isDirectorCall && this.director) {
          this.director.setStage?.(JamsilHeliDemoScenario.STAGES.COMPLETED);
          this.director.stop?.();
          return null;
        }
      }
    }

    // Outer harness boundary: build a frozen, FOV/range-limited observation packet.
    // The pilot NEVER receives sim, foliage, or the unfiltered buildingData array.
    // Combine streamed Seoul/Jamsil vector-tile buildings with procedural foliage buildings.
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
    this._obsTick = (this._obsTick ?? 0) + 1;
    const observation = buildHelicopterObservation(telemetry, rawBuildings, {
      tick: this._obsTick,
      noiseEnabled: true,
    });
    const activeTarget = this.completed
      ? { ...wp, idleOnGround: true }
      : { ...this.currentWaypoint };
    const rawCtrl = this.pilot.computeControls(observation, activeTarget, dt);
    const checked = validateHelicopterCommand(rawCtrl);
    const ctrl = checked.ok
      ? checked.command
      : { collective: observation.hoverCollectiveEst ?? 0.52, elevator: 0, aileron: 0, rudder: 0 };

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
