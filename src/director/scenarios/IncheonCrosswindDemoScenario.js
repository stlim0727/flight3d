import * as THREE from 'three';
import { t } from '../../i18n/index.js';
import { INCHEON_AIRFIELD } from '../../geospatial/IncheonFlightSurface.js';
import { APPROACH_DATA } from '../../config/approachData.js';
import { airportSpawnPlan } from '../../config/airportSpawnPlan.js';
import { setSimulationWind, WindField } from '../../physics/WindField.js';
import { flyBank, flyVerticalPath } from '../PilotControlLaws.js';
import { CameraSystem } from '../../cameras/CameraSystem.js';

const clamp = THREE.MathUtils.clamp;
const STAGES = {
  INTERCEPT: 60,
  FINAL: 61,
  ROLLOUT: 62,
  COMPLETED: 63,
};

const approach = INCHEON_AIRFIELD.approach;
const runwayLength = Math.hypot(
  approach.end.x - approach.threshold.x,
  approach.end.z - approach.threshold.z,
);
const headingRad = (approach.headingDeg * Math.PI) / 180;
const forward = { x: Math.sin(headingRad), z: -Math.cos(headingRad) };
const right = { x: -forward.z, z: forward.x };
const GLIDESLOPE_TAN = Math.tan((3.0 * Math.PI) / 180);

function aircraftApproachConfig(aircraftId) {
  if (aircraftId === 'C172') {
    return {
      interceptIas: 72,
      finalIas: 64,
      interceptFlap: 1,
      finalFlap: 2,
      flareHeightM: 6,
      retardHeightM: 8,
      maxBankDeg: 22,
      useReverser: false,
      pitchTrim: 1.4,
    };
  }
  if (aircraftId === 'F16') {
    return {
      interceptIas: 185,
      finalIas: 165,
      interceptFlap: 0,
      finalFlap: 0,
      flareHeightM: 10,
      retardHeightM: 12,
      maxBankDeg: 25,
      useReverser: false,
      pitchTrim: 0.4,
    };
  }
  return {
    interceptIas: 150,
    finalIas: 138,
    interceptFlap: 2,
    finalFlap: 5,
    flareHeightM: 14,
    retardHeightM: 12,
    maxBankDeg: 25,
    useReverser: true,
    pitchTrim: 1.4,
  };
}

function wrapDeg(deg) {
  let d = deg;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

/**
 * Automated demonstration of the Incheon RWY 15R strong crosswind (19 kt) + gust
 * offset approach and landing using continuous physics control laws.
 */
export class IncheonCrosswindDemoScenario {
  static STAGES = STAGES;

  constructor(director, simulator) {
    this.director = director;
    this.sim = simulator;
    this.result = { status: 'pending', airborne: false, touchdown: false };
    this.stopHold = 0;
    this.rolloutPitchDeg = 3.0;
    this.crossIntegral = 0;
  }

  enterStage(stage) {
    const sim = this.sim;
    const cfg = aircraftApproachConfig(sim.currentAircraftId);

    if (stage === STAGES.INTERCEPT) {
      this.stopHold = 0;
      this.crossIntegral = 0;
      this.rolloutPitchDeg = 3.0;
      this.result = { status: 'running', airborne: true, touchdown: false, stages: [] };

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
      sim.engines?.setThrottle?.(sim.controls.throttle);
      sim.engines?.setReverser?.(false, true);
      sim.gear?.setGearTarget?.(true);
      if (sim.gear) sim.gear.gearState = 1;
      sim.aero?.setFlapPosition?.(cfg.interceptFlap);
      if (sim.aero) {
        sim.aero.spoilers = 0;
        sim.aero.pitchTrim = cfg.pitchTrim;
      }
      sim.controls.pitchTrim = cfg.pitchTrim;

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
      sim.aero?.setFlapPosition?.(cfg.finalFlap);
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

  update(dt = 1 / 120) {
    const sim = this.sim;
    const tel = sim.telemetry;
    const director = this.director;
    const stage = director.currentStage;
    const cfg = aircraftApproachConfig(sim.currentAircraftId);
    const { along, cross } = this.coordinates();
    const ground = INCHEON_AIRFIELD.elevationM;
    const wheelHeight = sim.gear?.cgGroundHeightM ?? 3.5;
    const heightAboveRunway = sim.position.y - ground - wheelHeight;

    sim.controls.setVirtualInput('brakes', 0);

    if (stage === STAGES.INTERCEPT) {
      // Intercept the extended 15R centerline while crabbing into the crosswind.
      const desiredTrackDeg = approach.headingDeg - THREE.MathUtils.radToDeg(Math.atan2(cross, 900));
      const actualTrackDeg = Math.hypot(sim.linearVelocity.x, sim.linearVelocity.z) > 10
        ? THREE.MathUtils.radToDeg(Math.atan2(sim.linearVelocity.x, -sim.linearVelocity.z))
        : tel.headingDeg;
      const trackError = wrapDeg(desiredTrackDeg - actualTrackDeg);
      const targetBank = clamp(trackError * 1.15, -cfg.maxBankDeg, cfg.maxBankDeg);
      flyBank(sim, targetBank, tel);
      sim.controls.setVirtualInput('rudder', clamp(-sim.aero.beta * 1.8, -0.35, 0.35));

      const glideHeight = Math.max(0, -along * GLIDESLOPE_TAN);
      const alongSpeed = Math.hypot(sim.linearVelocity.x, sim.linearVelocity.z);
      const pathVz = clamp(
        -GLIDESLOPE_TAN * alongSpeed + (glideHeight - heightAboveRunway) * 0.14,
        -6.5,
        -1.2,
      );
      if (sim.aero) sim.aero.spoilers = tel.iasKnots > cfg.interceptIas + 8 ? 0.5 : 0;
      flyVerticalPath(sim, pathVz, cfg.interceptIas, tel);

      if ((Math.abs(cross) < 65 && along > -3800) || along > -2200) {
        if (sim.aero) sim.aero.spoilers = 0;
        director.setStage(STAGES.FINAL);
      }
      if (along > 1500) this.fail('Missed intercept before runway');
    } else if (stage === STAGES.FINAL) {
      // Hold extended centerline with ground-track guidance + gentle integral trim
      // so the aircraft crabs into the 19 kt crosswind and gusts automatically.
      this.crossIntegral = clamp(this.crossIntegral + cross * dt, -400, 400);
      const interceptAngle = THREE.MathUtils.radToDeg(Math.atan2(cross + this.crossIntegral * 0.12, 420));
      const desiredTrackDeg = approach.headingDeg - clamp(interceptAngle, -22, 22);
      const actualTrackDeg = Math.hypot(sim.linearVelocity.x, sim.linearVelocity.z) > 10
        ? THREE.MathUtils.radToDeg(Math.atan2(sim.linearVelocity.x, -sim.linearVelocity.z))
        : tel.headingDeg;
      const trackError = wrapDeg(desiredTrackDeg - actualTrackDeg);
      const bankLimit = heightAboveRunway < 12 ? 8 : cfg.maxBankDeg;
      const targetBank = clamp(trackError * 1.1, -bankLimit, bankLimit);
      flyBank(sim, targetBank, tel);

      // Decrab smoothly during flare to align nose with runway heading.
      if (heightAboveRunway < cfg.flareHeightM) {
        const headingError = wrapDeg(approach.headingDeg - tel.headingDeg);
        sim.controls.setVirtualInput('rudder', clamp(headingError * 0.045, -0.75, 0.75));
      } else {
        sim.controls.setVirtualInput('rudder', clamp(-sim.aero.beta * 1.8, -0.35, 0.35));
      }

      const glideHeight = Math.max(0, -along * GLIDESLOPE_TAN);
      const alongSpeed = Math.hypot(sim.linearVelocity.x, sim.linearVelocity.z);
      const pathVz = clamp(
        -GLIDESLOPE_TAN * alongSpeed + (glideHeight - heightAboveRunway) * 0.25,
        -5.5,
        -0.5,
      );
      const flareVz = -0.18 * Math.max(0, heightAboveRunway);
      const useFlare = heightAboveRunway < cfg.flareHeightM;
      const targetVz = useFlare ? Math.max(flareVz, pathVz, -0.8) : pathVz;
      const retard = clamp(heightAboveRunway / cfg.retardHeightM, 0, 1);
      flyVerticalPath(sim, targetVz, useFlare ? cfg.finalIas - 6 : cfg.finalIas, tel, 0, null, retard);

      const mainsDown = sim.gear?.contacts?.slice(1).some(c => c.isGrounded);
      if (this.result.airborne && mainsDown) {
        this.result.touchdown = true;
        this.result.touchdownAlong = along;
        this.result.touchdownCross = cross;
        this.rolloutPitchDeg = clamp(tel.pitchDeg, 0, 4);
        director.setStage(STAGES.ROLLOUT);
      }
      if (along > 2600) this.fail('Runway overrun before touchdown');
    } else if (stage === STAGES.ROLLOUT) {
      const noseDown = Boolean(sim.gear?.contacts?.[0]?.isGrounded);
      this.rolloutPitchDeg = Math.max(0, this.rolloutPitchDeg - dt * 2.0);
      flyVerticalPath(sim, 0, 0, tel, 0, this.rolloutPitchDeg);

      const groundSpeedMs = Math.hypot(sim.linearVelocity.x, sim.linearVelocity.z);
      const reversing = cfg.useReverser && noseDown && tel.iasKnots > 25;
      sim.controls.setVirtualInput('aileron', clamp(-0.08 * tel.rollDeg, -0.35, 0.35));
      const headingErr = wrapDeg(approach.headingDeg - tel.headingDeg - cross * 0.35);
      sim.controls.setVirtualInput('rudder', clamp(headingErr * 0.05, -0.8, 0.8));
      if (sim.aero) sim.aero.spoilers = noseDown ? 1.0 : 0.0;
      sim.controls.setVirtualInput('brakes', noseDown ? 1.0 : 0.0);
      sim.gear?.setBrakes?.(noseDown ? 1.0 : 0.0);
      if (cfg.useReverser) sim.engines?.setReverser?.(reversing, Boolean(tel.onGround));
      sim.controls.setVirtualInput('throttle', reversing ? 1.0 : 0.0);

      const allGrounded = Boolean(sim.gear?.contacts?.every(c => c.isGrounded));
      const stopped = allGrounded && groundSpeedMs < 0.5 && along >= 0 && along <= runwayLength && Math.abs(cross) < 35;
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
