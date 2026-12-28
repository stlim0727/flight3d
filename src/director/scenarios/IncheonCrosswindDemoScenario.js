import * as THREE from 'three';
import { t } from '../../i18n/index.js';
import { INCHEON_AIRFIELD } from '../../geospatial/IncheonFlightSurface.js';
import { APPROACH_DATA } from '../../config/approachData.js';
import { airportSpawnPlan } from '../../config/airportSpawnPlan.js';
import { setSimulationWind, WindField } from '../../physics/WindField.js';
import { PilotPerception } from '../../pilot/PilotPerception.js';
import { CameraSystem } from '../../cameras/CameraSystem.js';
import { resetFlightSessionState } from '../../core/flightSessionState.js';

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
      decisionPeriodS: 0.20,
      reactionDelayS: 0.14,
      stickStep: 0.04,
      rudderStep: 0.05,
      throttleStep: 0.06,
      perceptionScale: 1.5,
      trackDeadbandDeg: 1.6,
      vzDeadbandMps: 0.28,
      iasDeadbandKt: 3.0,
      bankDeadbandDeg: 1.6,
      interceptIas: 74,
      finalIas: 62,
      interceptFlap: 1,
      finalFlap: 2,
      flareHeightM: 5,
      retardHeightM: 8,
      flarePitchKick: 0.0,
      maxBankDeg: 22,
      aimPointM: 250,
      interceptDistM: 320,
      rolloutBrake: 0.75,
      useReverser: false,
      pitchTrim: 1.4,
      aileronGain: 0.032,
      rollDamp: 0.024,
      elevatorGain: 0.10,
      pitchDamp: 0.075,
      throttleGain: 0.032,
      rudderGain: 0.04,
      sensorSeed: 172,
    };
  }
  if (aircraftId === 'F16') {
    return {
      decisionPeriodS: 0.14,
      reactionDelayS: 0.10,
      stickStep: 0.02,
      rudderStep: 0.03,
      throttleStep: 0.04,
      perceptionScale: 1.2,
      trackDeadbandDeg: 1.2,
      vzDeadbandMps: 0.22,
      iasDeadbandKt: 3.5,
      bankDeadbandDeg: 1.2,
      interceptIas: 200,
      finalIas: 185,
      interceptFlap: 0,
      finalFlap: 0,
      flareHeightM: 22,
      retardHeightM: 16,
      flarePitchKick: 0.06,
      maxBankDeg: 22,
      maxAileron: 0.28,
      maxElevator: 0.30,
      aimPointM: 320,
      interceptDistM: 260,
      rolloutBrake: 0.85,
      useReverser: false,
      pitchTrim: 0.4,
      aileronGain: 0.011,
      rollDamp: 0.007,
      elevatorGain: 0.055,
      pitchDamp: 0.024,
      useFlcsDamping: true,
      throttleGain: 0.028,
      rudderGain: 0.03,
      sensorSeed: 16,
    };
  }
  return {
    decisionPeriodS: 0.22,
    reactionDelayS: 0.16,
    stickStep: 0.04,
    rudderStep: 0.05,
    throttleStep: 0.06,
    perceptionScale: 1.5,
    trackDeadbandDeg: 0.8,
    vzDeadbandMps: 0.25,
    iasDeadbandKt: 3.0,
    bankDeadbandDeg: 0.8,
    interceptIas: 155,
    finalIas: 142,
    interceptFlap: 2,
    finalFlap: 5,
    flareHeightM: 22,
    retardHeightM: 10,
    maxBankDeg: 22,
    aimPointM: 300,
    interceptDistM: 480,
    rolloutBrake: 1.0,
    useReverser: true,
    pitchTrim: 1.4,
    aileronGain: 0.042,
    rollDamp: 0.050,
    elevatorGain: 0.095,
    pitchDamp: 0.13,
    throttleGain: 0.030,
    rudderGain: 0.04,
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
      crossM: ((profile.sensorSeed % 7) - 3) * 1.2,
      glideM: ((profile.sensorSeed % 5) - 2) * 0.8,
      iasKt: ((profile.sensorSeed % 3) - 1) * 1.0,
    };
    this.prevRollDeg = null;
    this.prevPitchDeg = null;
  }

  enterStage(stage) {
    const sim = this.sim;
    const profile = pilotProfile(sim.currentAircraftId);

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
      this.nextDecisionS = Math.min(this.nextDecisionS, this.elapsedS);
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

    const dtDec = Math.max(0.05, profile.decisionPeriodS);
    // Human pilot always estimates rates from noisy perceived attitude — never raw sim.angularVelocity.
    const rollRateDegS = this.prevRollDeg === null ? 0 : clamp((estRoll - this.prevRollDeg) / dtDec, -60, 60);
    const pitchRateDegS = this.prevPitchDeg === null ? 0 : clamp((estPitch - this.prevPitchDeg) / dtDec, -30, 30);
    this.prevRollDeg = estRoll;
    this.prevPitchDeg = estPitch;
    const maxAil = profile.maxAileron ?? 0.5;
    const maxEl = profile.maxElevator ?? 0.45;
    // When the airframe's FLCS provides rate damping, the human pilot commands stick attitude without chasing rate.
    const pilotRollDamp = profile.useFlcsDamping ? 0 : profile.rollDamp;
    const pilotPitchDamp = profile.useFlcsDamping ? 0 : profile.pitchDamp;

    const cmd = { ...this.activeCommand };
    cmd.brakes = 0;

    if (stage === STAGES.INTERCEPT) {
      const trackGain = sim.currentAircraftId === 'F16' ? 0.55 : 0.9;
      const desiredTrackDeg = approach.headingDeg - clamp(THREE.MathUtils.radToDeg(Math.atan2(estCross, 850)), -28, 28);
      const trackErr = applyDeadband(wrapDeg(desiredTrackDeg - estTrackDeg), profile.trackDeadbandDeg);
      const targetBank = clamp(trackErr * (sim.currentAircraftId === 'F16' ? 0.7 : 1.1), -profile.maxBankDeg, profile.maxBankDeg);
      const bankErr = applyDeadband(targetBank - estRoll, profile.bankDeadbandDeg);
      cmd.aileron = clamp(quantize(bankErr * profile.aileronGain - rollRateDegS * pilotRollDamp, profile.stickStep), -maxAil, maxAil);
      // Rough foot coordination instead of perfect beta cancellation.
      cmd.rudder = clamp(quantize(-sim.aero.beta * 0.8, profile.rudderStep), -0.35, 0.35);

      const glideHeight = Math.max(0, (profile.aimPointM - along) * GLIDESLOPE_TAN) + this.humanBias.glideM;
      const desiredVz = clamp(-GLIDESLOPE_TAN * trueGs + (glideHeight - estAgl) * 0.14, -6.0, -1.0);
      const vzErr = applyDeadband(desiredVz - estVz, profile.vzDeadbandMps);
      cmd.elevator = clamp(quantize(vzErr * profile.elevatorGain - pitchRateDegS * pilotPitchDamp, profile.stickStep), -maxEl, maxEl);

      const iasErr = applyDeadband(profile.interceptIas - estIas, profile.iasDeadbandKt);
      if (iasErr !== 0) {
        cmd.throttle = clamp(quantize(cmd.throttle + clamp(iasErr * profile.throttleGain * 0.3, -0.15, 0.15), profile.throttleStep), 0.1, 0.9);
      }
      cmd.spoilers = estIas > profile.interceptIas + 10 ? 0.5 : 0;
    } else if (stage === STAGES.FINAL) {
      const interceptDeg = clamp(THREE.MathUtils.radToDeg(Math.atan2(estCross, profile.interceptDistM ?? 480)), -22, 22);
      const desiredTrackDeg = approach.headingDeg - interceptDeg;
      const trackErr = applyDeadband(wrapDeg(desiredTrackDeg - estTrackDeg), estAgl < profile.flareHeightM ? 0.8 : profile.trackDeadbandDeg);
      const isFighter = sim.currentAircraftId === 'F16';
      const nearGroundHeight = isFighter ? 10 : Math.max(12, profile.flareHeightM * 0.8);
      const nearGround = estAgl < nearGroundHeight;
      const bankLimit = nearGround ? 5 : (estAgl < 30 ? 9 : profile.maxBankDeg);
      const trackGain = 0.85;
      // Blend smoothly from crab to into-wind wing-low while continuing to track centerline against gusts.
      const baseSlipDeg = sim.currentAircraftId === 'C172' ? -3.0 : -1.5;
      const slipBlend = nearGround ? clamp(1 - estAgl / Math.max(1, nearGroundHeight), 0, 1) : 0;
      const targetBank = clamp(trackErr * trackGain + baseSlipDeg * slipBlend, -bankLimit, bankLimit);
      const bankErr = applyDeadband(targetBank - estRoll, nearGround ? 0.4 : profile.bankDeadbandDeg);
      cmd.aileron = clamp(quantize(bankErr * (nearGround ? profile.aileronGain * 1.4 : profile.aileronGain) - rollRateDegS * pilotRollDamp, profile.stickStep), -maxAil, maxAil);

      // Hold crab until flare height, then kick rudder in coarse steps to decrab.
      if (estAgl < profile.flareHeightM) {
        const headingErr = applyDeadband(wrapDeg(approach.headingDeg - estHeading), 1.0);
        cmd.rudder = clamp(quantize(headingErr * profile.rudderGain, profile.rudderStep), -0.65, 0.65);
      } else {
        cmd.rudder = clamp(quantize(-sim.aero.beta * 0.8, profile.rudderStep), -0.35, 0.35);
      }

      const glideHeight = Math.max(0, (profile.aimPointM - along) * GLIDESLOPE_TAN) + this.humanBias.glideM;
      const pathVz = clamp(-GLIDESLOPE_TAN * trueGs + (glideHeight - estAgl) * 0.20, -5.0, -0.6);
      const flare = estAgl < profile.flareHeightM;
      const flareFactor = flare ? clamp(1 - estAgl / Math.max(1, profile.flareHeightM), 0, 1) : 0;
      const desiredVz = flare ? Math.max(-0.10 * Math.max(0, estAgl), -0.65) : pathVz;
      const vzErr = applyDeadband(desiredVz - estVz, flare ? 0.14 : profile.vzDeadbandMps);
      const flareKick = flare ? (profile.flarePitchKick ?? 0.10) * (0.4 + 0.6 * flareFactor) : 0;
      cmd.elevator = clamp(quantize(vzErr * profile.elevatorGain - pitchRateDegS * pilotPitchDamp + flareKick, profile.stickStep), flare ? -0.15 : -maxEl, maxEl + (flare ? 0.15 : 0));

      if (estAgl < profile.retardHeightM) {
        cmd.throttle = Math.max(0, quantize(cmd.throttle - 0.15, profile.throttleStep));
      } else {
        // Scale B738 Vref by sqrt(mass / 66000) so light airframes do not float down the runway.
        const massScale = sim.currentAircraftId === 'B738' && Number.isFinite(sim.aero?.mass)
          ? clamp(Math.sqrt(sim.aero.mass / 66000), 0.88, 1.05)
          : 1;
        const targetFinalIas = profile.finalIas * massScale;
        const iasErr = applyDeadband(targetFinalIas - estIas, profile.iasDeadbandKt);
        if (iasErr !== 0) {
          cmd.throttle = clamp(quantize(cmd.throttle + clamp(iasErr * profile.throttleGain * 0.3, -0.12, 0.12), profile.throttleStep), 0.1, 0.85);
        }
      }
      cmd.spoilers = 0;
    } else if (stage === STAGES.ROLLOUT) {
      const noseDown = Boolean(sim.gear?.contacts?.[0]?.isGrounded);
      const isLightGa = sim.currentAircraftId === 'C172';
      const isFighter = sim.currentAircraftId === 'F16';
      // Crosswind rollout: level wings firmly without over-controlling narrow-track gear.
      const targetRoll = isLightGa ? -3.0 : isFighter ? -1.5 : 0;
      const rollErr = applyDeadband(targetRoll - estRoll, isFighter ? 1.0 : 0.5);
      const rolloutAilMax = isFighter ? 0.20 : (isLightGa ? 1.0 : 0.5);
      const rolloutAilGain = isFighter ? 0.022 : (isLightGa ? 0.095 : 0.065);
      const rolloutRollDamp = isFighter ? 0.014 : profile.rollDamp;
      // Hold steady into-wind aileron on light high-wing GA rollout to keep the upwind wing down.
      const crosswindAilBias = isLightGa && estIas > 20 ? -0.35 : 0;
      let rollAil = clamp(quantize(crosswindAilBias + rollErr * rolloutAilGain - rollRateDegS * rolloutRollDamp, profile.stickStep), -rolloutAilMax, rolloutAilMax);
      if (isFighter) rollAil = 0; // FLCS roll damper handles high-speed narrow-gear rollout stabilization.
      cmd.aileron = rollAil;
      // Gentle, bounded rudder steering avoids high-speed ground-loop oscillations in crosswind.
      const isAirliner = sim.currentAircraftId === 'B738';
      const rudderMax = isFighter && estIas > 80 ? 0.16 : (isAirliner ? 0.55 : 0.35);
      // Above 80 kt, narrow-gear fighters hold runway heading instead of swerving toward centerline.
      const crossBias = isFighter && estIas > 80
        ? 0
        : (isAirliner ? clamp(estCross * 0.45, -14, 14) : clamp(estCross * 0.2, -10, 10));
      const headingErr = applyDeadband(wrapDeg(approach.headingDeg - estHeading - crossBias), isAirliner ? 0.6 : 1.0);
      cmd.rudder = clamp(quantize(headingErr * (isAirliner ? 0.045 : 0.03), profile.rudderStep), -rudderMax, rudderMax);
      cmd.elevator = isFighter && !noseDown ? 0.08 : (isLightGa && estIas > 30 ? 0.30 : 0);
      cmd.spoilers = noseDown ? 1.0 : 0.0;
      const fighterBrake = estIas > 110 ? 0.5 : (profile.rolloutBrake ?? 0.85);
      const mainsBalanced = Boolean(sim.gear?.contacts?.[1]?.isGrounded && sim.gear?.contacts?.[2]?.isGrounded);
      const stableRoll = Math.abs(sim.telemetry?.rollDeg ?? 0) < 3.5;
      const allowFighterBrake = noseDown && mainsBalanced && stableRoll;
      const lightGaBrake = (noseDown && mainsBalanced && stableRoll)
        ? (estIas > 35 ? 0.25 : 0.55)
        : 0.0;
      cmd.brakes = isFighter
        ? (allowFighterBrake ? fighterBrake : 0.0)
        : (isLightGa ? lightGaBrake : (noseDown ? (profile.rolloutBrake ?? 0.9) : 0.0));
      cmd.reverser = profile.useReverser && noseDown && estIas > 25;
      cmd.throttle = cmd.reverser ? 1.0 : 0.0;
    }

    return cmd;
  }

  _applyCommand(cmd) {
    const sim = this.sim;
    const profile = pilotProfile(sim.currentAircraftId);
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
