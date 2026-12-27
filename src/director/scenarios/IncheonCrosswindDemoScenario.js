import * as THREE from 'three';
import { t } from '../../i18n/index.js';
import { INCHEON_AIRFIELD } from '../../geospatial/IncheonFlightSurface.js';
import { APPROACH_DATA } from '../../config/approachData.js';
import { airportSpawnPlan } from '../../config/airportSpawnPlan.js';
import { setSimulationWind, WindField } from '../../physics/WindField.js';
import { PilotPerception } from '../../pilot/PilotPerception.js';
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
const FEET_PER_METER = 3.280839895013123;
const KNOTS_PER_MPS = 1.9438444924406;
const FPM_PER_MPS = 196.8503937007874;

/** Snap a continuous pilot intention to a coarse hand/foot detent step. */
function quantize(value, step) {
  if (!Number.isFinite(value) || step <= 0) return 0;
  return Math.round(value / step) * step;
}

/** Ignore small deviations a human pilot would not chase in gusty air. */
function applyDeadband(value, threshold) {
  return Math.abs(value) < threshold ? 0 : value;
}

function wrapDeg(deg) {
  let d = deg;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

/**
 * Per-aircraft human pilot profile: distinct scan cadence, reaction latency,
 * perception roughness, control quantization, and deadbands.
 */
function pilotProfile(aircraftId) {
  if (aircraftId === 'C172') {
    return {
      decisionPeriodS: 0.22,
      reactionDelayS: 0.22,
      stickStep: 0.06,
      rudderStep: 0.08,
      throttleStep: 0.08,
      perceptionScale: 2.8,
      trackDeadbandDeg: 2.0,
      vzDeadbandMps: 0.35,
      iasDeadbandKt: 3.5,
      bankDeadbandDeg: 2.0,
      interceptIas: 75,
      finalIas: 67, // includes human gust buffer
      interceptFlap: 1,
      finalFlap: 2,
      flareHeightM: 6,
      retardHeightM: 8,
      maxBankDeg: 22,
      useReverser: false,
      pitchTrim: 1.4,
      aileronGain: 0.028,
      elevatorGain: 0.14,
      throttleGain: 0.032,
      rudderGain: 0.04,
      sensorSeed: 172,
    };
  }
  if (aircraftId === 'F16') {
    return {
      decisionPeriodS: 0.18,
      reactionDelayS: 0.18,
      stickStep: 0.05,
      rudderStep: 0.06,
      throttleStep: 0.06,
      perceptionScale: 2.0,
      trackDeadbandDeg: 1.6,
      vzDeadbandMps: 0.30,
      iasDeadbandKt: 4.0,
      bankDeadbandDeg: 1.8,
      interceptIas: 190,
      finalIas: 170,
      interceptFlap: 0,
      finalFlap: 0,
      flareHeightM: 10,
      retardHeightM: 12,
      maxBankDeg: 26,
      useReverser: false,
      pitchTrim: 0.4,
      aileronGain: 0.024,
      elevatorGain: 0.11,
      throttleGain: 0.028,
      rudderGain: 0.035,
      sensorSeed: 16,
    };
  }
  return {
    decisionPeriodS: 0.28,
    reactionDelayS: 0.30,
    stickStep: 0.06,
    rudderStep: 0.08,
    throttleStep: 0.08,
    perceptionScale: 2.4,
    trackDeadbandDeg: 1.8,
    vzDeadbandMps: 0.32,
    iasDeadbandKt: 3.5,
    bankDeadbandDeg: 2.0,
    interceptIas: 155,
    finalIas: 143, // +5 kt gust additive
    interceptFlap: 2,
    finalFlap: 5,
    flareHeightM: 14,
    retardHeightM: 12,
    maxBankDeg: 22,
    useReverser: true,
    pitchTrim: 1.4,
    aileronGain: 0.026,
    elevatorGain: 0.13,
    throttleGain: 0.030,
    rudderGain: 0.038,
    sensorSeed: 738,
  };
}

function emptyCommand() {
  return {
    aileron: 0,
    elevator: 0,
    rudder: 0,
    throttle: 0.35,
    brakes: 0,
    spoilers: 0,
    reverser: false,
  };
}

/**
 * Human-like demonstration of the Incheon RWY 15R strong crosswind (19 kt) + gust
 * offset approach and landing. Uses noisy perception (PilotPerception), discrete
 * decision cadence, reaction delay, deadbands, and coarse quantized control inputs
 * instead of a precise closed-loop model-inversion autopilot.
 */
export class IncheonCrosswindDemoScenario {
  static STAGES = STAGES;

  constructor(director, simulator) {
    this.director = director;
    this.sim = simulator;
    this.result = { status: 'pending', airborne: false, touchdown: false };
    this.stopHold = 0;
    this.elapsedS = 0;
    this.tick = 0;
    this.nextDecisionS = 0;
    this.perception = null;
    this.commandQueue = [];
    this.activeCommand = emptyCommand();
    this.lastObservation = null;
    this.pilotDecisionCount = 0;
    this.humanBias = { crossM: 0, glideM: 0, iasKt: 0 };
  }

  _resetPilot(profile) {
    this.elapsedS = 0;
    this.tick = 0;
    this.nextDecisionS = 0;
    this.commandQueue = [];
    this.activeCommand = emptyCommand();
    this.activeCommand.throttle = 0.35;
    this.lastObservation = null;
    this.pilotDecisionCount = 0;
    this.perception = new PilotPerception({
      sensorSeed: profile.sensorSeed,
      noise: true,
      physicsHz: 120,
      mission: 'landing',
      runway: {
        headingDeg: approach.headingDeg,
        elevationM: INCHEON_AIRFIELD.elevationM,
      },
    });
    // Slight persistent human judgement drift per aircraft sortie (deterministic).
    this.humanBias = {
      crossM: ((profile.sensorSeed % 7) - 3) * 1.8,
      glideM: ((profile.sensorSeed % 5) - 2) * 1.2,
      iasKt: ((profile.sensorSeed % 3) - 1) * 1.5,
    };
  }

  enterStage(stage) {
    const sim = this.sim;
    const profile = pilotProfile(sim.currentAircraftId);

    if (stage === STAGES.INTERCEPT) {
      this.stopHold = 0;
      this.result = { status: 'running', airborne: true, touchdown: false, stages: [] };
      this._resetPilot(profile);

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

  _buildSnapshot(along, cross) {
    const sim = this.sim;
    const tel = sim.telemetry;
    const ground = INCHEON_AIRFIELD.elevationM;
    const wheelHeight = sim.gear?.cgGroundHeightM ?? 3.5;
    const aglM = Math.max(0, sim.position.y - ground - wheelHeight);
    const groundSpeedMps = Math.hypot(sim.linearVelocity.x, sim.linearVelocity.z);
    const mainsDown = Boolean(sim.gear?.contacts?.slice(1).some(c => c.isGrounded));
    return {
      iasKnots: tel.iasKnots,
      groundSpeedKnots: groundSpeedMps * KNOTS_PER_MPS,
      pitchDeg: tel.pitchDeg,
      rollDeg: tel.rollDeg,
      headingDeg: tel.headingDeg,
      altitudeFt: sim.position.y * FEET_PER_METER,
      radioAltFt: aglM * FEET_PER_METER,
      vsiFpm: sim.linearVelocity.y * FPM_PER_MPS,
      runwayS: along,
      centerlineOffsetM: cross,
      weightOnWheels: mainsDown,
      elevator: this.activeCommand.elevator,
      aileron: this.activeCommand.aileron,
      rudder: this.activeCommand.rudder,
      throttle: this.activeCommand.throttle,
      brakes: this.activeCommand.brakes,
    };
  }

  /** Amplify sensor noise to reflect coarse human instrument/visual estimation. */
  _perceived(obs, scale, keyPath, truthFallback) {
    const [group, key] = keyPath.split('.');
    const entry = obs?.[group]?.[key];
    if (!entry || entry.status !== 'available') return truthFallback;
    const err = entry.mean - truthFallback;
    return truthFallback + err * scale;
  }

  _decideHumanCommand(profile, stage, obs, along, cross) {
    const sim = this.sim;
    const tel = sim.telemetry;
    const ground = INCHEON_AIRFIELD.elevationM;
    const wheelHeight = sim.gear?.cgGroundHeightM ?? 3.5;
    const trueAgl = sim.position.y - ground - wheelHeight;
    const trueGs = Math.hypot(sim.linearVelocity.x, sim.linearVelocity.z);
    const trueTrackDeg = trueGs > 10
      ? THREE.MathUtils.radToDeg(Math.atan2(sim.linearVelocity.x, -sim.linearVelocity.z))
      : tel.headingDeg;

    const s = profile.perceptionScale;
    const estIas = this._perceived(obs, s, 'instruments.iasKnots', tel.iasKnots) + this.humanBias.iasKt;
    const estRoll = this._perceived(obs, s, 'instruments.rollDeg', tel.rollDeg);
    const estPitch = this._perceived(obs, s, 'instruments.pitchDeg', tel.pitchDeg);
    const estHeading = this._perceived(obs, s, 'instruments.headingDeg', tel.headingDeg);
    const estVz = this._perceived(obs, s, 'instruments.vsiFpm', sim.linearVelocity.y * FPM_PER_MPS) / FPM_PER_MPS;
    const estCross = this._perceived(obs, s, 'navigation.centerlineOffsetM', cross) + this.humanBias.crossM;
    const estAgl = this._perceived(obs, s * 0.8, 'instruments.radioAltFt', Math.max(0, trueAgl) * FEET_PER_METER) / FEET_PER_METER;
    // Human visual ground-track judgment carries rough angular error too.
    const estTrackDeg = trueTrackDeg + (estHeading - tel.headingDeg) * 0.8;

    const cmd = { ...this.activeCommand };
    cmd.brakes = 0;

    if (stage === STAGES.INTERCEPT) {
      const desiredTrackDeg = approach.headingDeg - clamp(THREE.MathUtils.radToDeg(Math.atan2(estCross, 850)), -28, 28);
      const trackErr = applyDeadband(wrapDeg(desiredTrackDeg - estTrackDeg), profile.trackDeadbandDeg);
      const targetBank = clamp(trackErr * 1.1, -profile.maxBankDeg, profile.maxBankDeg);
      const bankErr = applyDeadband(targetBank - estRoll, profile.bankDeadbandDeg);
      cmd.aileron = clamp(quantize(-bankErr * profile.aileronGain, profile.stickStep), -0.6, 0.6);
      // Rough foot coordination instead of perfect beta cancellation.
      cmd.rudder = clamp(quantize(-sim.aero.beta * 1.2, profile.rudderStep), -0.35, 0.35);

      const glideHeight = Math.max(0, -along * GLIDESLOPE_TAN) + this.humanBias.glideM;
      const desiredVz = clamp(-GLIDESLOPE_TAN * trueGs + (glideHeight - estAgl) * 0.14, -6.5, -1.0);
      const vzErr = applyDeadband(desiredVz - estVz, profile.vzDeadbandMps);
      cmd.elevator = clamp(quantize(vzErr * profile.elevatorGain - estPitch * 0.01, profile.stickStep), -0.5, 0.5);

      const iasErr = applyDeadband(profile.interceptIas - estIas, profile.iasDeadbandKt);
      if (iasErr !== 0) {
        cmd.throttle = clamp(quantize(cmd.throttle + clamp(iasErr * profile.throttleGain * 0.3, -0.15, 0.15), profile.throttleStep), 0.1, 0.9);
      }
      cmd.spoilers = estIas > profile.interceptIas + 10 ? 0.5 : 0;
    } else if (stage === STAGES.FINAL) {
      const interceptDeg = clamp(THREE.MathUtils.radToDeg(Math.atan2(estCross, 420)), -22, 22);
      const desiredTrackDeg = approach.headingDeg - interceptDeg;
      const trackErr = applyDeadband(wrapDeg(desiredTrackDeg - estTrackDeg), profile.trackDeadbandDeg);
      const bankLimit = estAgl < 12 ? 8 : profile.maxBankDeg;
      const targetBank = clamp(trackErr * 1.05, -bankLimit, bankLimit);
      const bankErr = applyDeadband(targetBank - estRoll, profile.bankDeadbandDeg);
      cmd.aileron = clamp(quantize(-bankErr * profile.aileronGain, profile.stickStep), -0.55, 0.55);

      // Hold crab until flare height, then kick rudder in coarse steps to decrab.
      if (estAgl < profile.flareHeightM) {
        const headingErr = applyDeadband(wrapDeg(approach.headingDeg - estHeading), 1.5);
        cmd.rudder = clamp(quantize(headingErr * profile.rudderGain, profile.rudderStep), -0.75, 0.75);
      } else {
        cmd.rudder = clamp(quantize(-sim.aero.beta * 1.2, profile.rudderStep), -0.35, 0.35);
      }

      const glideHeight = Math.max(0, -along * GLIDESLOPE_TAN) + this.humanBias.glideM;
      const pathVz = clamp(-GLIDESLOPE_TAN * trueGs + (glideHeight - estAgl) * 0.24, -5.5, -0.6);
      const flare = estAgl < profile.flareHeightM;
      const desiredVz = flare ? Math.max(-0.20 * Math.max(0, estAgl), -1.0) : pathVz;
      const vzErr = applyDeadband(desiredVz - estVz, flare ? 0.22 : profile.vzDeadbandMps);
      cmd.elevator = clamp(quantize(vzErr * profile.elevatorGain + (flare ? 0.08 : 0), profile.stickStep), -0.5, 0.65);

      if (estAgl < profile.retardHeightM) {
        cmd.throttle = Math.max(0, quantize(cmd.throttle - 0.15, profile.throttleStep));
      } else {
        const iasErr = applyDeadband(profile.finalIas - estIas, profile.iasDeadbandKt);
        if (iasErr !== 0) {
          cmd.throttle = clamp(quantize(cmd.throttle + clamp(iasErr * profile.throttleGain * 0.3, -0.12, 0.12), profile.throttleStep), 0.1, 0.85);
        }
      }
      cmd.spoilers = 0;
    } else if (stage === STAGES.ROLLOUT) {
      const noseDown = Boolean(sim.gear?.contacts?.[0]?.isGrounded);
      const rollErr = applyDeadband(-estRoll, 1.5);
      cmd.aileron = clamp(quantize(rollErr * 0.04, profile.stickStep), -0.35, 0.35);
      const headingErr = applyDeadband(wrapDeg(approach.headingDeg - estHeading - estCross * 0.35), 1.5);
      cmd.rudder = clamp(quantize(headingErr * 0.045, profile.rudderStep), -0.8, 0.8);
      cmd.elevator = noseDown ? 0 : quantize(0.12, profile.stickStep);
      cmd.spoilers = noseDown ? 1.0 : 0.0;
      cmd.brakes = noseDown ? 1.0 : 0.0;
      cmd.reverser = profile.useReverser && noseDown && estIas > 25;
      cmd.throttle = cmd.reverser ? 1.0 : 0.0;
    }

    return cmd;
  }

  _applyCommand(cmd) {
    const sim = this.sim;
    sim.controls.setVirtualInput('aileron', cmd.aileron);
    sim.controls.setVirtualInput('elevator', cmd.elevator);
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
    const profile = pilotProfile(sim.currentAircraftId);
    const { along, cross } = this.coordinates();

    if (!this.perception) this._resetPilot(profile);
    this.elapsedS += dt;
    this.tick += 1;

    const mainsDown = Boolean(sim.gear?.contacts?.slice(1).some(c => c.isGrounded));
    this.perception.updateContact(mainsDown, this.tick);

    // Sample noisy perception and emit a coarse command at the human scan cadence.
    if (this.elapsedS >= this.nextDecisionS) {
      this.nextDecisionS = this.elapsedS + profile.decisionPeriodS;
      const obs = this.perception.sample(this._buildSnapshot(along, cross), this.tick);
      this.lastObservation = obs;
      const cmd = this._decideHumanCommand(profile, stage, obs, along, cross);
      this.pilotDecisionCount += 1;
      this.commandQueue.push({
        applyAtS: this.elapsedS + profile.reactionDelayS,
        cmd,
      });
    }

    // Apply delayed human control movements as they come due.
    while (this.commandQueue.length > 0 && this.commandQueue[0].applyAtS <= this.elapsedS) {
      this.activeCommand = this.commandQueue.shift().cmd;
    }
    this._applyCommand(this.activeCommand);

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
