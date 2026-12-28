import { PilotPerception } from './PilotPerception.js';
import { HumanPilotLoop } from './HumanPilotLoop.js';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const FEET_PER_METER = 3.280839895013123;
const KNOTS_PER_MPS = 1.9438444924406;
const FPM_PER_MPS = 196.8503937007874;

export const LANDING_PHASES = Object.freeze({
  INTERCEPT: 'intercept',
  FINAL: 'final',
  ROLLOUT: 'rollout',
});

function clamp(value, min, max) {
  return value < min ? min : (value > max ? max : value);
}

/** Snap a continuous pilot intention to a coarse hand/foot detent step. */
export function quantizeControl(value, step) {
  if (!Number.isFinite(value) || step <= 0) return 0;
  return Math.round(value / step) * step;
}

/** Ignore small deviations a human pilot would not chase in gusty air. */
export function applyDeadband(value, threshold) {
  return Math.abs(value) < threshold ? 0 : value;
}

function wrapDeg(deg) {
  let d = deg;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

export function emptyLandingCommand() {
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
 * Declarative per-aircraft human pilot profiles for fixed-wing runway landings.
 * All aircraft differences live here as data rather than branching in control code.
 */
export const FIXED_WING_PILOT_PROFILES = Object.freeze({
  C172: Object.freeze({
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
    interceptTrackGain: 0.9,
    interceptBankGain: 1.1,
    flareHeightM: 5,
    nearGroundHeightM: 12,
    retardHeightM: 8,
    flarePitchKick: 0.0,
    baseSlipDeg: -3.0,
    maxBankDeg: 22,
    aimPointM: 250,
    interceptDistM: 320,
    massRefKg: null,
    rolloutTargetRollDeg: -3.0,
    rolloutRollDeadbandDeg: 0.5,
    rolloutAilMax: 1.0,
    rolloutAilGain: 0.095,
    rolloutRollDamp: 0.024,
    rolloutCrosswindAilBias: -0.35,
    rolloutCrosswindAilMinIasKt: 20,
    rolloutUseFlcsOnly: false,
    rolloutRudderMax: 0.35,
    rolloutHighSpeedRudderMax: null,
    rolloutHighSpeedKt: null,
    rolloutCrossGain: 0.2,
    rolloutCrossBiasMaxDeg: 10,
    rolloutHeadingDeadbandDeg: 1.0,
    rolloutRudderGain: 0.03,
    rolloutNoseUpElevator: 0,
    rolloutHighSpeedElevator: 0.30,
    rolloutHighSpeedElevatorKt: 30,
    rolloutBrakeMode: 'balanced',
    rolloutBrakeSpeedSplitKt: 35,
    rolloutHighSpeedBrake: 0.25,
    rolloutBrake: 0.55,
    useReverser: false,
    pitchTrim: 1.4,
    aileronGain: 0.032,
    rollDamp: 0.024,
    elevatorGain: 0.10,
    pitchDamp: 0.075,
    useFlcsDamping: false,
    throttleGain: 0.032,
    rudderGain: 0.04,
    sensorSeed: 172,
  }),
  F16: Object.freeze({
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
    interceptTrackGain: 0.55,
    interceptBankGain: 0.7,
    flareHeightM: 22,
    nearGroundHeightM: 10,
    retardHeightM: 16,
    flarePitchKick: 0.06,
    baseSlipDeg: -1.5,
    maxBankDeg: 22,
    maxAileron: 0.28,
    maxElevator: 0.30,
    aimPointM: 320,
    interceptDistM: 260,
    massRefKg: null,
    rolloutTargetRollDeg: -1.5,
    rolloutRollDeadbandDeg: 1.0,
    rolloutAilMax: 0.20,
    rolloutAilGain: 0.022,
    rolloutRollDamp: 0.014,
    rolloutCrosswindAilBias: 0,
    rolloutCrosswindAilMinIasKt: 0,
    rolloutUseFlcsOnly: true,
    rolloutRudderMax: 0.35,
    rolloutHighSpeedRudderMax: 0.16,
    rolloutHighSpeedKt: 80,
    rolloutCrossGain: 0.2,
    rolloutCrossBiasMaxDeg: 10,
    rolloutHeadingDeadbandDeg: 1.0,
    rolloutRudderGain: 0.03,
    rolloutNoseUpElevator: 0.08,
    rolloutHighSpeedElevator: 0,
    rolloutHighSpeedElevatorKt: null,
    rolloutBrakeMode: 'balanced',
    rolloutBrakeSpeedSplitKt: 110,
    rolloutHighSpeedBrake: 0.5,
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
  }),
  B738: Object.freeze({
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
    interceptTrackGain: 0.9,
    interceptBankGain: 1.1,
    flareHeightM: 22,
    nearGroundHeightM: 17.6,
    retardHeightM: 10,
    flarePitchKick: 0.10,
    baseSlipDeg: -1.5,
    maxBankDeg: 22,
    aimPointM: 300,
    interceptDistM: 480,
    massRefKg: 66000,
    rolloutTargetRollDeg: 0,
    rolloutRollDeadbandDeg: 0.5,
    rolloutAilMax: 0.5,
    rolloutAilGain: 0.065,
    rolloutRollDamp: 0.050,
    rolloutCrosswindAilBias: 0,
    rolloutCrosswindAilMinIasKt: 0,
    rolloutUseFlcsOnly: false,
    rolloutRudderMax: 0.55,
    rolloutHighSpeedRudderMax: null,
    rolloutHighSpeedKt: null,
    rolloutCrossGain: 0.45,
    rolloutCrossBiasMaxDeg: 14,
    rolloutHeadingDeadbandDeg: 0.6,
    rolloutRudderGain: 0.045,
    rolloutNoseUpElevator: 0,
    rolloutHighSpeedElevator: 0,
    rolloutHighSpeedElevatorKt: null,
    rolloutBrakeMode: 'nose-down',
    rolloutBrakeSpeedSplitKt: null,
    rolloutHighSpeedBrake: null,
    rolloutBrake: 1.0,
    useReverser: true,
    pitchTrim: 1.4,
    aileronGain: 0.042,
    rollDamp: 0.050,
    elevatorGain: 0.095,
    pitchDamp: 0.13,
    useFlcsDamping: false,
    throttleGain: 0.030,
    rudderGain: 0.04,
    sensorSeed: 738,
  }),
});

export function resolveFixedWingPilotProfile(aircraftId) {
  return FIXED_WING_PILOT_PROFILES[aircraftId] ?? FIXED_WING_PILOT_PROFILES.B738;
}

/**
 * Compute target altitude and flight-path slope along either a standard flat
 * glideslope or a curved uphill/downhill flare trajectory (e.g. Lukla RW06).
 */
export function computeApproachPath(runway, along, aimPointM, defaultGlideslopeTan) {
  const elevationM = runway.elevationM ?? 0;
  const slopeRatio = runway.slopeRatio ?? 0;
  if (!slopeRatio && !runway.flareLengthM) {
    return {
      glideHeightM: Math.max(0, (aimPointM - along) * defaultGlideslopeTan),
      pathSlope: -defaultGlideslopeTan,
    };
  }
  const touchdownS = runway.touchdownS ?? aimPointM;
  const flareLengthM = Math.max(1, runway.flareLengthM ?? 650);
  const approachSlope = Math.abs(runway.approachSlopeRatio ?? defaultGlideslopeTan);
  const touchdownSlope = runway.touchdownSlopeRatio ?? (slopeRatio * 0.76);
  const distance = Math.max(0, touchdownS - along);
  const curvature = (touchdownSlope + approachSlope) / flareLengthM;
  const d = Math.min(distance, flareLengthM);
  const touchdownAlt = elevationM + touchdownS * slopeRatio + (runway.touchdownHeightOffsetM ?? 1.5);
  const curveAlt = touchdownAlt - touchdownSlope * d + 0.5 * curvature * d * d;
  const targetAlt = distance > flareLengthM
    ? curveAlt + (distance - flareLengthM) * approachSlope
    : (along > touchdownS ? touchdownAlt + (along - touchdownS) * touchdownSlope : curveAlt);
  const pathSlope = distance > flareLengthM ? -approachSlope : touchdownSlope - curvature * distance;
  const localRunwayElevation = elevationM + along * slopeRatio;
  return {
    glideHeightM: targetAlt - localRunwayElevation,
    pathSlope,
  };
}

/**
 * Shared human-like fixed-wing runway landing pilot.
 *
 * Uses noisy perception (`PilotPerception`), discrete scan cadence, reaction
 * latency queue, deadbands, and coarse quantized control steps. All aircraft
 * differences come from the declarative `profile` object; all airport geometry
 * comes from the injected `runway` specification.
 */
export class FixedWingLandingPilot {
  constructor({ profile, runway, physicsHz = 120 } = {}) {
    this.profile = profile ?? FIXED_WING_PILOT_PROFILES.B738;
    this.runway = runway ?? { headingDeg: 0, elevationM: 0, gsAngleDeg: 3.0 };
    this.physicsHz = physicsHz;
    this.glideslopeTan = Math.tan((this.runway.gsAngleDeg ?? 3.0) * DEG_TO_RAD);
    this.reset(this.profile, this.runway);
  }

  reset(profile = this.profile, runway = this.runway) {
    this.profile = profile;
    this.runway = runway;
    this.glideslopeTan = Math.tan((runway.gsAngleDeg ?? 3.0) * DEG_TO_RAD);
    const initialCommand = emptyLandingCommand();
    if (this.loop) {
      this.loop.reset({
        initialCommand,
        decisionPeriodS: profile.decisionPeriodS,
        reactionDelayS: profile.reactionDelayS,
      });
    } else {
      this.loop = new HumanPilotLoop({
        decisionPeriodS: profile.decisionPeriodS,
        reactionDelayS: profile.reactionDelayS,
        initialCommand,
      });
    }
    this.lastObservation = null;
    this.perception = new PilotPerception({
      sensorSeed: profile.sensorSeed,
      noise: true,
      physicsHz: this.physicsHz,
      mission: 'landing',
      runway: {
        headingDeg: runway.headingDeg,
        elevationM: runway.elevationM,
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

  get elapsedS() { return this.loop.elapsedS; }
  get tick() { return this.loop.tick; }
  get nextDecisionS() { return this.loop.nextDecisionS; }
  get commandQueue() { return this.loop.commandQueue; }
  get activeCommand() { return this.loop.activeCommand; }
  get pilotDecisionCount() { return this.loop.decisionCount; }

  /** Request an immediate re-scan on the next tick (e.g. on touchdown transition). */
  requestImmediateDecision() {
    this.loop.requestImmediateDecision();
  }

  _buildSnapshot(sim, along, cross) {
    const tel = sim.telemetry;
    const wheelHeight = sim.gear?.cgGroundHeightM ?? 3.5;
    const aglM = Math.max(0, sim.position.y - this.runway.elevationM - wheelHeight);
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

  decideCommand(phase, obs, sim, along, cross) {
    const profile = this.profile;
    const tel = sim.telemetry;
    const ground = this.runway.elevationM;
    const runwayHeadingDeg = this.runway.headingDeg;
    const aimPointM = this.runway.aimPointM ?? profile.aimPointM;
    const wheelHeight = sim.gear?.cgGroundHeightM ?? 3.5;
    const trueAgl = sim.position.y - ground - wheelHeight;
    const trueGs = Math.hypot(sim.linearVelocity.x, sim.linearVelocity.z);
    const trueTrackDeg = trueGs > 10
      ? Math.atan2(sim.linearVelocity.x, -sim.linearVelocity.z) * RAD_TO_DEG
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

    if (phase === LANDING_PHASES.INTERCEPT) {
      const desiredTrackDeg = runwayHeadingDeg - clamp(Math.atan2(estCross, 850) * RAD_TO_DEG, -28, 28);
      const trackErr = applyDeadband(wrapDeg(desiredTrackDeg - estTrackDeg), profile.trackDeadbandDeg);
      const targetBank = clamp(trackErr * profile.interceptBankGain, -profile.maxBankDeg, profile.maxBankDeg);
      const bankErr = applyDeadband(targetBank - estRoll, profile.bankDeadbandDeg);
      cmd.aileron = clamp(quantizeControl(bankErr * profile.aileronGain - rollRateDegS * pilotRollDamp, profile.stickStep), -maxAil, maxAil);
      // Rough foot coordination instead of perfect beta cancellation.
      cmd.rudder = clamp(quantizeControl(-sim.aero.beta * 0.8, profile.rudderStep), -0.35, 0.35);

      const path = computeApproachPath(this.runway, along, aimPointM, this.glideslopeTan);
      const glideHeight = path.glideHeightM + this.humanBias.glideM;
      const maxInterceptVz = (this.runway.slopeRatio ?? 0) > 0 ? 6.0 : -1.0;
      const desiredVz = clamp(path.pathSlope * trueGs + (glideHeight - estAgl) * 0.14, -6.0, maxInterceptVz);
      const vzErr = applyDeadband(desiredVz - estVz, profile.vzDeadbandMps);
      cmd.elevator = clamp(quantizeControl(vzErr * profile.elevatorGain - pitchRateDegS * pilotPitchDamp, profile.stickStep), -maxEl, maxEl);

      const iasErr = applyDeadband(profile.interceptIas - estIas, profile.iasDeadbandKt);
      if (iasErr !== 0) {
        cmd.throttle = clamp(quantizeControl(cmd.throttle + clamp(iasErr * profile.throttleGain * 0.3, -0.15, 0.15), profile.throttleStep), 0.1, 0.9);
      }
      cmd.spoilers = estIas > profile.interceptIas + 10 ? 0.5 : 0;
    } else if (phase === LANDING_PHASES.FINAL) {
      const interceptDeg = clamp(Math.atan2(estCross, profile.interceptDistM ?? 480) * RAD_TO_DEG, -22, 22);
      const desiredTrackDeg = runwayHeadingDeg - interceptDeg;
      const trackErr = applyDeadband(wrapDeg(desiredTrackDeg - estTrackDeg), estAgl < profile.flareHeightM ? 0.8 : profile.trackDeadbandDeg);
      const nearGroundHeight = profile.nearGroundHeightM;
      const nearGround = estAgl < nearGroundHeight;
      const bankLimit = nearGround ? 5 : (estAgl < 30 ? 9 : profile.maxBankDeg);
      // Blend smoothly from crab to into-wind wing-low while continuing to track centerline against gusts.
      const slipBlend = nearGround ? clamp(1 - estAgl / Math.max(1, nearGroundHeight), 0, 1) : 0;
      const targetBank = clamp(trackErr * 0.85 + profile.baseSlipDeg * slipBlend, -bankLimit, bankLimit);
      const bankErr = applyDeadband(targetBank - estRoll, nearGround ? 0.4 : profile.bankDeadbandDeg);
      cmd.aileron = clamp(quantizeControl(bankErr * (nearGround ? profile.aileronGain * 1.4 : profile.aileronGain) - rollRateDegS * pilotRollDamp, profile.stickStep), -maxAil, maxAil);

      // Hold crab until flare height, then kick rudder in coarse steps to decrab.
      if (estAgl < profile.flareHeightM) {
        const headingErr = applyDeadband(wrapDeg(runwayHeadingDeg - estHeading), 1.0);
        cmd.rudder = clamp(quantizeControl(headingErr * profile.rudderGain, profile.rudderStep), -0.65, 0.65);
      } else {
        cmd.rudder = clamp(quantizeControl(-sim.aero.beta * 0.8, profile.rudderStep), -0.35, 0.35);
      }

      const path = computeApproachPath(this.runway, along, aimPointM, this.glideslopeTan);
      const glideHeight = path.glideHeightM + this.humanBias.glideM;
      const maxPathVz = (this.runway.slopeRatio ?? 0) > 0 ? 6.0 : -0.6;
      const pathVz = clamp(path.pathSlope * trueGs + (glideHeight - estAgl) * 0.20, -5.0, maxPathVz);
      const flare = estAgl < profile.flareHeightM;
      const flareFactor = flare ? clamp(1 - estAgl / Math.max(1, profile.flareHeightM), 0, 1) : 0;
      const desiredVz = flare ? Math.max(-0.10 * Math.max(0, estAgl), -0.65) : pathVz;
      const vzErr = applyDeadband(desiredVz - estVz, flare ? 0.14 : profile.vzDeadbandMps);
      const flareKick = flare ? profile.flarePitchKick * (0.4 + 0.6 * flareFactor) : 0;
      cmd.elevator = clamp(quantizeControl(vzErr * profile.elevatorGain - pitchRateDegS * pilotPitchDamp + flareKick, profile.stickStep), flare ? -0.15 : -maxEl, maxEl + (flare ? 0.15 : 0));

      if (estAgl < profile.retardHeightM) {
        cmd.throttle = Math.max(0, quantizeControl(cmd.throttle - 0.15, profile.throttleStep));
      } else {
        // Scale Vref by sqrt(mass / massRefKg) so light airframes do not float down the runway.
        const massScale = profile.massRefKg && Number.isFinite(sim.aero?.mass)
          ? clamp(Math.sqrt(sim.aero.mass / profile.massRefKg), 0.88, 1.05)
          : 1;
        const targetFinalIas = profile.finalIas * massScale;
        const iasErr = applyDeadband(targetFinalIas - estIas, profile.iasDeadbandKt);
        if (iasErr !== 0) {
          cmd.throttle = clamp(quantizeControl(cmd.throttle + clamp(iasErr * profile.throttleGain * 0.3, -0.12, 0.12), profile.throttleStep), 0.1, 0.85);
        }
      }
      cmd.spoilers = 0;
    } else if (phase === LANDING_PHASES.ROLLOUT) {
      const noseDown = Boolean(sim.gear?.contacts?.[0]?.isGrounded);
      const highSpeed = profile.rolloutHighSpeedKt !== null && estIas > profile.rolloutHighSpeedKt;

      // Crosswind rollout: level wings firmly without over-controlling narrow-track gear.
      const rollErr = applyDeadband(profile.rolloutTargetRollDeg - estRoll, profile.rolloutRollDeadbandDeg);
      const crosswindAilBias = estIas > profile.rolloutCrosswindAilMinIasKt
        ? profile.rolloutCrosswindAilBias
        : 0;
      const rollAil = clamp(
        quantizeControl(crosswindAilBias + rollErr * profile.rolloutAilGain - rollRateDegS * profile.rolloutRollDamp, profile.stickStep),
        -profile.rolloutAilMax,
        profile.rolloutAilMax,
      );
      cmd.aileron = profile.rolloutUseFlcsOnly ? 0 : rollAil;

      // Bounded rudder steering avoids high-speed ground-loop oscillations in crosswind.
      const rudderMax = highSpeed && profile.rolloutHighSpeedRudderMax !== null
        ? profile.rolloutHighSpeedRudderMax
        : profile.rolloutRudderMax;
      const crossBias = highSpeed
        ? 0
        : clamp(estCross * profile.rolloutCrossGain, -profile.rolloutCrossBiasMaxDeg, profile.rolloutCrossBiasMaxDeg);
      const headingErr = applyDeadband(wrapDeg(runwayHeadingDeg - estHeading - crossBias), profile.rolloutHeadingDeadbandDeg);
      cmd.rudder = clamp(quantizeControl(headingErr * profile.rolloutRudderGain, profile.rudderStep), -rudderMax, rudderMax);

      if (!noseDown && profile.rolloutNoseUpElevator > 0) {
        cmd.elevator = profile.rolloutNoseUpElevator;
      } else if (profile.rolloutHighSpeedElevatorKt !== null && estIas > profile.rolloutHighSpeedElevatorKt) {
        cmd.elevator = profile.rolloutHighSpeedElevator;
      } else {
        cmd.elevator = 0;
      }

      cmd.spoilers = noseDown ? 1.0 : 0.0;
      if (profile.rolloutBrakeMode === 'balanced') {
        const mainsBalanced = Boolean(sim.gear?.contacts?.[1]?.isGrounded && sim.gear?.contacts?.[2]?.isGrounded);
        const stableRoll = Math.abs(sim.telemetry?.rollDeg ?? 0) < 3.5;
        const speedBrake = profile.rolloutBrakeSpeedSplitKt !== null && estIas > profile.rolloutBrakeSpeedSplitKt
          ? profile.rolloutHighSpeedBrake
          : profile.rolloutBrake;
        cmd.brakes = (noseDown && mainsBalanced && stableRoll) ? speedBrake : 0.0;
      } else {
        cmd.brakes = noseDown ? profile.rolloutBrake : 0.0;
      }

      cmd.reverser = profile.useReverser && noseDown && estIas > 25;
      cmd.throttle = cmd.reverser ? 1.0 : 0.0;
    }

    return cmd;
  }

  /**
   * Advance perception cadence, reaction delay queue, and return the active
   * delayed command for this physics tick.
   */
  step(sim, phase, along, cross, dt = 1 / 120) {
    const mainsDown = Boolean(sim.gear?.contacts?.slice(1).some(c => c.isGrounded));
    this.perception.updateContact(mainsDown, this.tick + 1);
    return this.loop.step(dt, tick => {
      const obs = this.perception.sample(this._buildSnapshot(sim, along, cross), tick);
      this.lastObservation = obs;
      return this.decideCommand(phase, obs, sim, along, cross);
    });
  }
}

/**
 * Apply a landing command to the simulator, layering aircraft-side digital FLCS
 * rate damping and high-speed narrow-track rollout stabilization when enabled
 * by `profile.useFlcsDamping`. Separate from the human pilot's noisy/delayed stick.
 */
export function applyFixedWingLandingCommand(sim, cmd, profile, { isRollout = false } = {}) {
  let aileron = cmd.aileron;
  let elevator = cmd.elevator;
  if (profile.useFlcsDamping) {
    const rollRateDegS = -(sim.angularVelocity?.z ?? 0) * RAD_TO_DEG;
    const pitchRateDegS = (sim.angularVelocity?.x ?? 0) * RAD_TO_DEG;
    if (isRollout && Number.isFinite(sim.telemetry?.rollDeg)) {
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
