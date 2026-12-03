import * as THREE from 'three';
import { t } from '../../i18n/index.js';
import { CameraSystem } from '../../cameras/CameraSystem.js';
import { flyBank, flyVerticalPath } from '../PilotControlLaws.js';
import { prepareDemoClimbGuidance } from '../demoClimbGuidance.js';

const clamp = THREE.MathUtils.clamp;
const STAGES = { IDLE: -1, LINEUP: 60, TAKEOFF: 61, CANYON_CLIMB: 62, SKYLINE: 63, COMPLETED: 64 };
/** Executes a straight eastbound runway departure using the supplied route and presentation. */
export class RunwayDepartureScenario {
  static STAGES = STAGES;

  constructor(director, simulator, content) {
    this.content = content;
    this.director = director;
    this.sim = simulator;
    this.result = { status: 'idle' };
    this.climbTargets = this.content.climbTargets;
    this.pendingClimbGuidance = null;
  }

  enterStage(stage) {
    const sim = this.sim, director = this.director;
    const banner = key => {
      const stage = this.content.presentation[key];
      director.updateBanner(() => t(stage.title), () => t(stage.detail));
      if (!director.userCameraOverridden) {
        sim.cameraSystem.setMode(CameraSystem.MODES[stage.camera]);
        if (stage.orbit) sim.cameraSystem.resetDroneOrbit?.(...stage.orbit);
      }
    };
    if (stage === STAGES.LINEUP) {
      this.pendingClimbGuidance?.cancel();
      this.pendingClimbGuidance = null;
      this.climbTargets = this.content.climbTargets;
      this.result = { status: 'running', airborne: false, liftoffX: null, maxCenterlineM: 0, maxAirborneLineM: 0, minClearanceM: Infinity };
      sim.setPreset('runway', true);
      sim.controls.setVirtualInput('brakes', 1);
      sim.controls.setVirtualInput('throttle', 0);
      banner('lineup');
    } else if (stage === STAGES.TAKEOFF) {
      const proposedTargets = this.pendingClimbGuidance?.take();
      this.pendingClimbGuidance = null;
      this.climbTargets = proposedTargets ?? this.content.climbTargets;
      this.result.climbGuidance = proposedTargets ? 'guest' : 'baseline';
      banner('takeoff');
    } else if (stage === STAGES.CANYON_CLIMB) {
      banner('canyon');
    } else if (stage === STAGES.SKYLINE) {
      banner('skyline');
      this.skylineCut = false;
    } else if (stage === STAGES.COMPLETED) {
      this.result.status = 'completed';
      this.result.elapsedSeconds = director.totalTimer;
      director.stop(() => t(this.content.completeKey), false, { preserveThrottle: true });
    }
  }

  /** Heading that converges on the runway/canyon line, as the Cessna route pass does. */
  lineHeading(lookahead) {
    return this.content.headingDeg - Math.atan2(this.sim.position.z - this.content.lineZ, lookahead) * 180 / Math.PI;
  }

  headingError(target) {
    return ((target - this.sim.telemetry.headingDeg + 540) % 360) - 180;
  }

  update() {
    const sim = this.sim, tel = sim.telemetry, director = this.director;
    const stage = director.currentStage, time = director.stageTimer;
    // The sea floor lies under the water east of the island; height is above whichever is higher.
    const surface = Math.max(sim.currentTerrain.getHeight(sim.position.x, sim.position.z),
      sim.currentTerrain.getWaterLevel?.() ?? -Infinity);
    const height = sim.position.y - surface - (sim.gear.cgGroundHeightM ?? 0);
    const offLine = Math.abs(sim.position.z - this.content.lineZ);

    if (stage === STAGES.LINEUP) {
      if (this.content.climbGuest && time < this.content.lineupSeconds && !this.pendingClimbGuidance && sim.gear.onGround && Number.isFinite(tel.iasKnots)
        && tel.iasKnots >= 0 && tel.iasKnots <= 20) {
        this.pendingClimbGuidance = prepareDemoClimbGuidance(this.content.climbGuest, {
          onGround: sim.gear.onGround, iasKnots: tel.iasKnots,
        });
      }
      sim.controls.setVirtualInput('brakes', 1);
      sim.controls.setVirtualInput('throttle', 0);
      sim.controls.setVirtualInput('elevator', 0);
      sim.controls.setVirtualInput('aileron', 0);
      sim.controls.setVirtualInput('rudder', 0);
      if (time >= this.content.lineupSeconds) director.setStage(STAGES.TAKEOFF);
      return;
    }

    const { climbRateMps, iasKnots } = this.climbTargets;
    sim.controls.setVirtualInput('brakes', 0);
    // The integrator sets the parking brake while the lineup holds the aircraft still on
    // the pedals, and only a pilot's own thrust lever releases it; release it here so the
    // takeoff roll does not sound TAKEOFF CONFIG.
    if (sim.controls.parkingBrake) sim.controls.setParkingBrake?.(false);
    if (sim.gear.onGround) {
      // Nosewheel steering and rudder share the pedal input: steer onto the centreline
      // with yaw-rate damping, so a crosswind cannot weathervane the roll off the runway.
      this.result.maxCenterlineM = Math.max(this.result.maxCenterlineM, offLine);
      const error = this.headingError(this.lineHeading(150));
      sim.controls.setVirtualInput('rudder', clamp(error * 0.05 + sim.angularVelocity.y * 1.5, -0.5, 0.5));
      sim.controls.setVirtualInput('aileron', clamp(-tel.rollDeg * 0.05, -0.2, 0.2));
      sim.controls.setVirtualInput('throttle', 1);
      if (tel.iasKnots >= this.content.rotateIasKnots) flyVerticalPath(sim, climbRateMps, iasKnots, tel, 0, 8);
      else sim.controls.setVirtualInput('elevator', 0);
    } else {
      if (this.result.liftoffX === null) this.result.liftoffX = sim.position.x;
      this.result.maxAirborneLineM = Math.max(this.result.maxAirborneLineM, offLine);
      this.result.minClearanceM = Math.min(this.result.minClearanceM, height);
      // Steer the ground track, not the nose: the wind correction angle is then flown
      // as crab instead of being left as a standing offset from the canyon line.
      const courseDeg = Math.atan2(sim.linearVelocity.x, -sim.linearVelocity.z) * 180 / Math.PI;
      const courseError = ((this.lineHeading(400) - courseDeg + 540) % 360) - 180;
      const bank = clamp(courseError * 1.5, -10, 10);
      flyBank(sim, bank, tel);
      sim.controls.setVirtualInput('rudder', clamp(-sim.aero.beta * 2, -0.2, 0.2));
      flyVerticalPath(sim, climbRateMps, iasKnots, tel);
      if (height > this.content.gearUpHeightM && tel.gearState > 0.1 && !tel.isTransit) sim.gear.setGearTarget(false);
    }

    if (stage === STAGES.TAKEOFF && !sim.gear.onGround && height > this.content.gearUpHeightM) {
      this.result.airborne = true;
      director.setStage(STAGES.CANYON_CLIMB);
    } else if (stage === STAGES.CANYON_CLIMB && sim.position.x > this.content.climbExitX) {
      director.setStage(STAGES.SKYLINE);
    } else if (stage === STAGES.SKYLINE) {
      const { exitCamera, exitCameraSeconds } = this.content.presentation.skyline;
      if (exitCamera && !this.skylineCut && !director.userCameraOverridden && time > exitCameraSeconds) {
        this.skylineCut = true;
        sim.cameraSystem.setMode(CameraSystem.MODES[exitCamera]);
      }
      if (sim.position.y >= this.content.handoffAltitudeM) director.setStage(STAGES.COMPLETED);
    }
    if (director.isActive && time > this.content.stageTimeoutSeconds) {
      this.result.status = 'failed';
      this.result.reason = `Stage ${stage} timeout`;
      director.stop(() => t(this.content.failedKey), false, { preserveThrottle: true });
    }
  }

  recordFailure(crash) {
    this.result.status = 'failed';
    this.result.reason = crash?.description || crash?.type || 'Aircraft damage';
  }

  stop() {
    this.pendingClimbGuidance?.cancel();
    this.pendingClimbGuidance = null;
    if (['pending', 'running'].includes(this.result.status)) this.result.status = 'cancelled';
  }
}
