import * as THREE from 'three';
import { t } from '../../i18n/index.js';
import { INCHEON_AIRFIELD } from '../../geospatial/IncheonFlightSurface.js';
import { APPROACH_DATA } from '../../config/approachData.js';
import { airportSpawnPlan } from '../../config/airportSpawnPlan.js';
import { setSimulationWind, WindField } from '../../physics/WindField.js';
import {
  FixedWingLandingPilot,
  LANDING_PHASES,
  resolveFixedWingPilotProfile,
} from '../../pilot/FixedWingLandingPilot.js';
import { CameraSystem } from '../../cameras/CameraSystem.js';
import { resetFlightSessionState } from '../../core/flightSessionState.js';

const clamp = THREE.MathUtils.clamp;
const STAGES = {
  INTERCEPT: 60,
  FINAL: 61,
  ROLLOUT: 62,
  COMPLETED: 63,
};

const STAGE_TO_PHASE = {
  [STAGES.INTERCEPT]: LANDING_PHASES.INTERCEPT,
  [STAGES.FINAL]: LANDING_PHASES.FINAL,
  [STAGES.ROLLOUT]: LANDING_PHASES.ROLLOUT,
};

const approach = INCHEON_AIRFIELD.approach;
const runwayLength = Math.hypot(
  approach.end.x - approach.threshold.x,
  approach.end.z - approach.threshold.z,
);
const headingRad = (approach.headingDeg * Math.PI) / 180;
const forward = { x: Math.sin(headingRad), z: -Math.cos(headingRad) };
const right = { x: -forward.z, z: forward.x };

const INCHEON_RUNWAY = Object.freeze({
  headingDeg: approach.headingDeg,
  elevationM: INCHEON_AIRFIELD.elevationM,
  gsAngleDeg: 3.0,
});

/**
 * Human-like demonstration of the Incheon RWY 15R strong crosswind (19 kt) + gust
 * offset approach and landing. Delegates perception, cadence, reaction latency,
 * deadbands, and coarse quantized control inputs to the shared `FixedWingLandingPilot`.
 */
export class IncheonCrosswindDemoScenario {
  static STAGES = STAGES;

  constructor(director, simulator) {
    this.director = director;
    this.sim = simulator;
    this.result = { status: 'pending', airborne: false, touchdown: false };
    this.stopHold = 0;
    this.pilot = null;
  }

  get pilotDecisionCount() {
    return this.pilot?.pilotDecisionCount ?? 0;
  }

  get lastObservation() {
    return this.pilot?.lastObservation ?? null;
  }

  get commandQueue() {
    return this.pilot?.commandQueue ?? [];
  }

  get activeCommand() {
    return this.pilot?.activeCommand ?? null;
  }

  _resetPilot(profile) {
    this.pilot = new FixedWingLandingPilot({
      profile,
      runway: INCHEON_RUNWAY,
      physicsHz: 120,
    });
  }

  enterStage(stage) {
    const sim = this.sim;
    const profile = resolveFixedWingPilotProfile(sim.currentAircraftId);

    if (stage === STAGES.INTERCEPT) {
      this.stopHold = 0;
      this.result = { status: 'running', airborne: true, touchdown: false, stages: [] };
      this._resetPilot(profile);

      resetFlightSessionState(sim, {
        clearCrash: true,
        clearWind: true,
        clearControls: true,
        onGround: false,
        releaseParkingBrake: true,
        resetAudio: false,
      });

      const groundClearance = sim.gear?.cgGroundHeightM ?? 3.5;
      const spawn = airportSpawnPlan('RKSI', 'challenge', {
        groundClearanceM: groundClearance,
        aircraftId: sim.currentAircraftId,
      });

      sim.position.set(spawn.x, spawn.y, spawn.z);
      sim.linearVelocity.set(spawn.vx, spawn.vy, spawn.vz);
      sim.angularVelocity.set(0, 0, 0);
      const pitchAttitude = THREE.MathUtils.degToRad(spawn.pitchDeg ?? 0);
      sim.quaternion.setFromEuler(new THREE.Euler(pitchAttitude, spawn.yaw, 0, 'YXZ'));
      sim.aircraft?.group?.position?.copy?.(sim.position);
      sim.aircraft?.group?.quaternion?.copy?.(sim.quaternion);
      sim.aircraft?.group?.updateMatrixWorld?.(true);
      sim.renderPose?.reset?.(sim.position, sim.quaternion);

      sim.controls.throttle = 0.35;
      sim.controls.setParkingBrake?.(false);
      sim.controls.brakes = 0;
      sim.gear?.setBrakes?.(0);
      sim.engines?.setThrottle?.(sim.controls.throttle);
      sim.engines?.setReverser?.(false, true);
      sim.gear?.setGearTarget?.(true);
      if (sim.gear) sim.gear.gearState = 1;
      sim.aero?.setFlapPosition?.(profile.interceptFlap);
      if (sim.aero) {
        sim.aero.spoilers = 0;
        sim.aero.pitchTrim = profile.pitchTrim;
      }
      sim.controls.pitchTrim = profile.pitchTrim;

      const windHeadingDeg = APPROACH_DATA.incheon?.headingDeg ?? approach.headingDeg;
      setSimulationWind(
        sim,
        new WindField({
          profile: 'incheon-crosswind-v1',
          runwayHeadingDeg: windHeadingDeg,
          seed: 15,
          crosswindSign: 1,
        }),
      );

      this.director.setTimeOfDay(16.5);
    }

    if (stage === STAGES.FINAL) {
      sim.aero?.setFlapPosition?.(profile.finalFlap);
    }

    if (stage === STAGES.ROLLOUT) {
      // Sample rollout attitude/winds promptly on touchdown instead of holding stale final commands.
      this.pilot?.requestImmediateDecision();
    }

    const name = {
      [STAGES.INTERCEPT]: 'intercept',
      [STAGES.FINAL]: 'final',
      [STAGES.ROLLOUT]: 'rollout',
    }[stage];

    if (name) {
      this.result.stages?.push?.(name);
      this.director.updateBanner(
        () => t(`demo.crosswind.stage.${name}`),
        () => t(`demo.crosswind.desc.${name}`),
      );
      if (!this.director.userCameraOverridden) {
        const mode = stage === STAGES.FINAL && sim.aircraft?.modelLoaded
          ? CameraSystem.MODES.COCKPIT
          : CameraSystem.MODES.CHASE;
        sim.cameraSystem?.setMode?.(mode);
      }
    }

    if (stage === STAGES.COMPLETED) {
      this.result.status = 'completed';
      this.result.elapsedSeconds = this.director.totalTimer;
      sim.controls?.setParkingBrake?.(true);
      this.director.stop(() => t('demo.crosswind.complete'), true);
    }
  }

  coordinates() {
    const dx = this.sim.position.x - approach.threshold.x;
    const dz = this.sim.position.z - approach.threshold.z;
    return {
      along: dx * forward.x + dz * forward.z,
      cross: dx * right.x + dz * right.z,
    };
  }

  _applyCommand(cmd) {
    const sim = this.sim;
    const profile = resolveFixedWingPilotProfile(sim.currentAircraftId);
    let aileron = cmd.aileron;
    let elevator = cmd.elevator;
    // Aircraft-side F-16 digital FLCS (separate from the human pilot's noisy/delayed stick):
    // full-time rate damping in flight plus high-speed narrow-track rollout wing leveling.
    if (profile.useFlcsDamping) {
      const rollRateDegS = -THREE.MathUtils.radToDeg(sim.angularVelocity?.z ?? 0);
      const pitchRateDegS = THREE.MathUtils.radToDeg(sim.angularVelocity?.x ?? 0);
      if (this.director.currentStage === STAGES.ROLLOUT && Number.isFinite(sim.telemetry?.rollDeg)) {
        const flcsAil = clamp(-sim.telemetry.rollDeg * 0.08 - rollRateDegS * 0.015, -0.35, 0.35);
        aileron = clamp(aileron + flcsAil, -0.4, 0.4);
        const noseDown = Boolean(sim.gear?.contacts?.[0]?.isGrounded);
        if (!noseDown) {
          // Gentle FLCS aerobrake pitch hold softens nose-gear touchdown after main-gear contact.
          elevator = clamp(0.10 - pitchRateDegS * 0.03, -0.1, 0.35);
        }
        // Cut wheel braking whenever one main gear lifts to avoid single-wheel ground-loop yaw.
        const mainsBalanced = Boolean(sim.gear?.contacts?.[1]?.isGrounded && sim.gear?.contacts?.[2]?.isGrounded);
        if (!mainsBalanced || Math.abs(sim.telemetry.rollDeg) >= 3.5) {
          sim.controls.setVirtualInput('brakes', 0);
          sim.gear?.setBrakes?.(0);
          sim.controls.setVirtualInput('aileron', aileron);
          sim.controls.setVirtualInput('elevator', elevator);
          sim.controls.setVirtualInput('rudder', cmd.rudder);
          sim.controls.setVirtualInput('throttle', cmd.throttle);
          if (sim.aero) sim.aero.spoilers = cmd.spoilers;
          return;
        }
      } else {
        aileron = clamp(aileron - rollRateDegS * profile.rollDamp, -0.6, 0.6);
        elevator = clamp(elevator - pitchRateDegS * profile.pitchDamp, -0.6, 0.6);
      }
    }
    sim.controls.setVirtualInput('aileron', aileron);
    sim.controls.setVirtualInput('elevator', elevator);
    sim.controls.setVirtualInput('rudder', cmd.rudder);
    sim.controls.setVirtualInput('throttle', cmd.throttle);
    sim.controls.setVirtualInput('brakes', cmd.brakes);
    sim.gear?.setBrakes?.(cmd.brakes);
    if (sim.aero) sim.aero.spoilers = cmd.spoilers;
    if (sim.engines?.setReverser) {
      sim.engines.setReverser(cmd.reverser, Boolean(sim.telemetry?.onGround));
    }
  }

  update(dt = 1 / 120) {
    const sim = this.sim;
    const director = this.director;
    const stage = director.currentStage;
    const profile = resolveFixedWingPilotProfile(sim.currentAircraftId);
    const { along, cross } = this.coordinates();

    if (!this.pilot) this._resetPilot(profile);
    const phase = STAGE_TO_PHASE[stage] ?? LANDING_PHASES.FINAL;
    const cmd = this.pilot.step(sim, phase, along, cross, dt);
    this._applyCommand(cmd);

    const mainsDown = Boolean(sim.gear?.contacts?.slice(1).some(c => c.isGrounded));
    if (stage === STAGES.INTERCEPT) {
      if ((Math.abs(cross) < 75 && along > -3800) || along > -2200) {
        if (sim.aero) sim.aero.spoilers = 0;
        director.setStage(STAGES.FINAL);
      }
      if (along > 1500) this.fail('Missed intercept before runway');
    } else if (stage === STAGES.FINAL) {
      if (this.result.airborne && mainsDown) {
        this.result.touchdown = true;
        this.result.touchdownAlong = along;
        this.result.touchdownCross = cross;
        director.setStage(STAGES.ROLLOUT);
      }
      if (along > 2600) this.fail('Runway overrun before touchdown');
    } else if (stage === STAGES.ROLLOUT) {
      const groundSpeedMs = Math.hypot(sim.linearVelocity.x, sim.linearVelocity.z);
      const allGrounded = Boolean(sim.gear?.contacts?.every(c => c.isGrounded));
      const stopped = allGrounded && groundSpeedMs < 0.5 && along >= 0 && along <= runwayLength && Math.abs(cross) < 40;
      this.stopHold = stopped ? this.stopHold + dt : 0;
      if (this.stopHold >= 2.0) {
        sim.engines?.setReverser?.(false, true);
        sim.controls.setVirtualInput('throttle', 0);
        sim.engines?.setThrottle?.(0);
        if (sim.aero) sim.aero.spoilers = 0;
        director.setStage(STAGES.COMPLETED);
      }
    }

    if (director.stageTimer > 240 || director.totalTimer > 360) {
      this.fail('Crosswind demo guidance timeout');
    }
  }

  recordFailure(crash) {
    this.result.status = 'failed';
    this.result.reason = crash?.description || crash?.type || 'Aircraft damage';
  }

  fail(reason) {
    this.result.status = 'failed';
    this.result.reason = reason;
    this.director.stop(() => t('demo.crosswind.failed'), false, { preserveThrottle: true });
  }

  stop() {
    if (['pending', 'running'].includes(this.result.status)) {
      this.result.status = 'cancelled';
    }
  }
}
