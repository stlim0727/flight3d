import { HelicopterPhysics } from '@stlim0727/flightsim-core';
import { HelicopterManeuverPilot } from '../../pilot/HelicopterManeuverPilot.js';
import { buildHelicopterObservation, validateHelicopterCommand } from '../../pilot/HelicopterObservation.js';
import { clearFlightCrashState } from '../../core/flightSessionState.js';

/**
 * True continuous MD 500 J-hook landing demo (~20-26 s).
 *
 * Geometry (top-down, LZ at (x0, z0)):
 *   - Stem (INBOUND): fast, low straight offset pass northbound along
 *     x = x0 + 2*R from z = z0 + 170 m to z = z0 + 0 m, descending 34 -> 26 m AGL.
 *     The LZ sits off the pilot's left bubble canopy in clear sight.
 *   - Hook (JHOOK_TURN): ONE single continuous 180° left decelerating break turn
 *     along the semicircle centered at (x0 + R, z0) with radius R = 42 m:
 *       theta 0   : (x0 + 84, z0)      heading N, ~27 m/s, ~26 m AGL
 *       theta pi/2: (x0 + 42, z0 - 42) heading W, ~16 m/s, ~16 m AGL
 *       theta pi  : (x0,      z0)      heading S,  ~3 m/s,  ~6 m AGL
 *     Continuous steep left bank + aft cyclic flare bleeds energy cleanly with
 *     zero flat downwind leg and zero S-wiggle.
 *   - Touchdown (LANDING): brief spot stabilize over the LZ and soft, level
 *     IGE vertical skid settle to flight idle.
 *
 * Flown exclusively by `HelicopterManeuverPilot` through 4-axis manual inputs
 * with zero omniscient augmentation:
 *   - `yawAssist = false` (pure manual anti-torque pedal control)
 *   - Frozen, FOV/range/noise-limited observations via `buildHelicopterObservation()`
 *   - Human scan cadence + reaction latency via `HumanPilotLoop`
 *   - Adaptive hover-collective & pedal-trim learning (no `hoverCollectiveEst`)
 */
export const JHOOK_HELI_ORIGIN = Object.freeze({
  airport: 'incheon',
  latitude: 37.50854,
  longitude: 127.13926,
  labelKo: '서울 잠실 오픈 패드',
  labelEn: 'Seoul · Jamsil Open Pad',
});

export const JHOOK_GEOMETRY = Object.freeze({
  radiusM: 42,
  inboundStartOffsetZM: 155,
  inboundSpeedMps: 27,
  inboundStartAglM: 34,
  hookEntryAglM: 25,
  hookExitAglM: 5.5,
  hookExitSpeedMps: 7.5,
  lookAheadRad: 0.56,
});

/**
 * Evaluate a point on the continuous J-hook semicircle relative to LZ (x0, z0, gY0).
 * @param {number} theta - Arc angle in [0, Math.PI]
 */
export function evaluateJHookArc(theta, x0 = 0, z0 = 0, gY0 = 0, geom = JHOOK_GEOMETRY) {
  const t = Math.max(0, Math.min(Math.PI, theta));
  const frac = t / Math.PI;
  const r = geom.radiusM;
  const cx = x0 + r;
  const cz = z0;
  // theta=0 -> (x0+2R, z0), theta=pi/2 -> (x0+R, z0-R), theta=pi -> (x0, z0)
  const x = cx + r * Math.cos(t);
  const z = cz - r * Math.sin(t);
  // Smooth monotonic energy & altitude bleed throughout the single hook turn
  const smooth = frac * frac * (3 - 2 * frac);
  const altM = gY0 + geom.hookEntryAglM * (1 - smooth) + geom.hookExitAglM * smooth;
  const speedMps = geom.inboundSpeedMps * (1 - smooth) + geom.hookExitSpeedMps * smooth;
  return { x, z, altM, speedMps, frac };
}

/**
 * Project current horizontal position onto the J-hook semicircle arc angle [0, pi].
 */
function arcThetaAt(px, pz, x0, z0, r) {
  const cx = x0 + r;
  const cz = z0;
  const ang = Math.atan2(-(pz - cz), px - cx);
  if (ang < -0.5) return Math.PI; // Slightly past exit into LZ
  return Math.max(0, Math.min(Math.PI, ang));
}

export class JamsilHeliJHookScenario {
  static STAGES = Object.freeze({
    IDLE: 0,
    INBOUND: 1,
    JHOOK_TURN: 2,
    LANDING: 3,
    COMPLETED: 4,
  });

  constructor(director = null) {
    this.director = director;
    this.pilot = new HelicopterManeuverPilot();
    this._padX = 0;
    this._padZ = 0;
    this._padGroundY = 0;
    this._arcTheta = 0;
    this._obsTick = 0;
    this.stage = 'IDLE';
    this.completed = false;
    this.result = { status: 'pending', airborne: false };
    this._hoverSettled = false;
  }

  enterStage(newStage) {
    const { STAGES } = JamsilHeliJHookScenario;
    if (newStage === STAGES.INBOUND) {
      this.start();
      this.director?.updateBanner?.(
        'MD 500 · J-Hook 착륙 데모',
        '보조 없는 숙련 파일럿 AI가 고속 오프셋 진입 후 단일 급선회 J-Hook으로 착륙합니다.',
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

    const r = JHOOK_GEOMETRY.radiusM;
    const startX = x0 + 2 * r;
    const startZ = z0 + JHOOK_GEOMETRY.inboundStartOffsetZM;
    const startY = gY0 + JHOOK_GEOMETRY.inboundStartAglM;
    const startVx = 0;
    const startVz = -JHOOK_GEOMETRY.inboundSpeedMps; // Heading North (-Z)

    if (sim) {
      if (!sim.helicopterPhysics) {
        sim.helicopterPhysics = new HelicopterPhysics();
      }
      // Zero omniscient pedal trim assist: pure manual anti-torque control.
      sim.helicopterPhysics.yawAssist = false;
      sim.helicopterPhysics.reset({ x: startX, y: startY, z: startZ, headingRad: 0, engineOn: true });
      sim.helicopterPhysics.velocity = [startVx, 0, startVz];
      sim.helicopterPhysics.ias = JHOOK_GEOMETRY.inboundSpeedMps;
      sim.position?.set?.(startX, startY, startZ);
      sim.linearVelocity?.set?.(startVx, 0, startVz);
      sim.quaternion?.set?.(0, 0, 0, 1);
      sim.angularVelocity?.set?.(0, 0, 0);
      sim._prevHeliGroundY = gY0;
      clearFlightCrashState(sim);
      if (sim.telemetry) {
        sim.telemetry.onGround = false;
        sim.telemetry.agl = JHOOK_GEOMETRY.inboundStartAglM;
        sim.telemetry.radioAltFt = JHOOK_GEOMETRY.inboundStartAglM * 3.28084;
        sim.telemetry.ias = JHOOK_GEOMETRY.inboundSpeedMps;
        sim.telemetry.iasKnots = JHOOK_GEOMETRY.inboundSpeedMps * 1.94384;
      }
    }

    this._padX = x0;
    this._padZ = z0;
    this._padGroundY = gY0;
    this._arcTheta = 0;
    this._obsTick = 0;
    this._hoverSettled = false;
    this.pilot.reset();
    // Seed airborne pilot state cleanly without giving it oracle physics values.
    this.pilot.hoverEstimate = 0.50;
    this.pilot.pedalTrim = -0.30;
    this.stage = 'INBOUND';
    this.completed = false;
    this.result = { status: 'pending', airborne: true };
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
    this.stage = 'IDLE';
    this.result = this.completed
      ? { status: 'completed', airborne: false }
      : { status: 'cancelled', airborne: Boolean(sim?.telemetry?.agl > 1) };
  }

  recordFailure(crashResult) {
    this.result = { status: 'failed', reason: crashResult?.reason ?? 'crash', airborne: false };
  }

  /**
   * Compute the active pure-pursuit target along the continuous J-hook path
   * based solely on achieved telemetry (zero scripted keyframes).
   */
  _computeTarget(telemetry) {
    const [px, py, pz] = telemetry.position;
    const horizSpeed = Math.hypot(telemetry.velocity[0], telemetry.velocity[2]);
    const x0 = this._padX;
    const z0 = this._padZ;
    const gY0 = this._padGroundY;
    const r = JHOOK_GEOMETRY.radiusM;
    const distPad = Math.hypot(px - x0, pz - z0);

    // Stage 1: Fast, straight low-level offset inbound pass northbound along x = x0 + 2*R
    if (this.stage === 'INBOUND') {
      if (pz <= z0 + 18) {
        this.stage = 'JHOOK_TURN';
        this.director?.setStage?.(JamsilHeliJHookScenario.STAGES.JHOOK_TURN);
      } else {
        const stemFrac = 1 - Math.max(0, Math.min(1, (pz - z0) / JHOOK_GEOMETRY.inboundStartOffsetZM));
        return {
          x: x0 + 2 * r,
          z: Math.min(pz - 50, z0 - 4),
          altM: gY0 + JHOOK_GEOMETRY.inboundStartAglM * (1 - stemFrac) + JHOOK_GEOMETRY.hookEntryAglM * stemFrac,
          speedMps: JHOOK_GEOMETRY.inboundSpeedMps,
          maxTiltDeg: 30,
          velToTilt: 0.052,
          decelGain: 0.9,
          obstacleClearanceM: 20,
        };
      }
    }

    // Stage 2: Single continuous 180° left decelerating break turn straight into the LZ
    if (this.stage === 'JHOOK_TURN') {
      const measuredTheta = arcThetaAt(px, pz, x0, z0, r);
      this._arcTheta = Math.max(this._arcTheta, measuredTheta);

      // Exit cleanly to landing flare once past the curve and close to the LZ
      if (this._arcTheta >= Math.PI - 0.18 || (this._arcTheta > Math.PI * 0.65 && distPad < 22)) {
        this.stage = 'LANDING';
        this._hoverSettled = false;
        this.director?.setStage?.(JamsilHeliJHookScenario.STAGES.LANDING);
      } else {
        const lookTheta = Math.min(Math.PI, this._arcTheta + JHOOK_GEOMETRY.lookAheadRad);
        const pt = evaluateJHookArc(lookTheta, x0, z0, gY0);
        // Stronger deceleration flare in the second half of the hook
        const flareBiasDeg = pt.frac > 0.4 ? 3 + 3 * (pt.frac - 0.4) / 0.6 : 1;
        return {
          x: pt.x,
          z: pt.z,
          altM: pt.altM,
          speedMps: Math.max(7.5, pt.speedMps),
          maxTiltDeg: 50,
          velToTilt: 0.068,
          decelGain: 0.95,
          flareBiasDeg,
          maxSinkMps: 4.5,
          obstacleClearanceM: 18,
        };
      }
    }

    // Stage 3: Stabilize right over the LZ, level out, and settle gently onto the skids
    const agl = telemetry.agl ?? Math.max(0, py - gY0);
    if (!this._hoverSettled && distPad <= 10 && agl <= 8.5 && horizSpeed <= 2.6) {
      this._hoverSettled = true;
    }

    if (!this._hoverSettled) {
      return {
        x: x0,
        z: z0,
        altM: gY0 + 5.0,
        speedMps: 10,
        maxTiltDeg: 24,
        maxSinkMps: 2.5,
        decelGain: 0.5,
        holdYawRad: Math.PI, // Facing South (+Z) matching J-hook rollout
        obstacleClearanceM: 18,
      };
    }

    return {
      x: x0,
      z: z0,
      altM: gY0 + 0.4,
      speedMps: 1.5,
      maxTiltDeg: 4.0, // Keep skids level on touchdown to prevent tail-rotor strike
      maxSinkMps: 1.1,
      holdYawRad: Math.PI,
      requireGround: true,
    };
  }

  /**
   * Advance scenario purely from achieved physics state and return validated
   * 4-axis pilot inputs.
   */
  update(telemetryOrDt, maybeDt = 1 / 60) {
    const isDirectorCall = typeof telemetryOrDt === 'number';
    const dt = isDirectorCall ? telemetryOrDt : maybeDt;
    const sim = this.director?.sim;
    const telemetry = isDirectorCall
      ? sim?.helicopterPhysics?.getTelemetry?.()
      : telemetryOrDt;
    if (!telemetry) return null;

    if (this.stage === 'IDLE') {
      this.start(0, 0, Math.max(0, telemetry.position[1] - telemetry.agl));
    } else if (isDirectorCall && this.stage === 'INBOUND' && sim) {
      const liveGroundY = sim.currentTerrain?.getHeight?.(this._padX, this._padZ)
        ?? sim.terrainProviderOverride?.getHeight?.(this._padX, this._padZ);
      if (Number.isFinite(liveGroundY) && Math.abs(liveGroundY - this._padGroundY) > 2.0) {
        const deltaY = liveGroundY - this._padGroundY;
        this._padGroundY = liveGroundY;
        if (sim.position) sim.position.y += deltaY;
        if (sim.helicopterPhysics?.position) sim.helicopterPhysics.position[1] += deltaY;
        if (Number.isFinite(sim._prevHeliGroundY)) sim._prevHeliGroundY += deltaY;
      }
    }

    if (this.stage === 'LANDING' && this._hoverSettled && telemetry.onGround) {
      this.completed = true;
      this.stage = 'COMPLETED';
      this.result = { status: 'completed', airborne: false };
      if (isDirectorCall && this.director) {
        this.director.setStage?.(JamsilHeliJHookScenario.STAGES.COMPLETED);
        this.director.stop?.();
        return null;
      }
    }

    const [px, , pz] = telemetry.position;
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
      ? { x: this._padX, z: this._padZ, altM: this._padGroundY, idleOnGround: true }
      : this._computeTarget(telemetry);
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
