/** Generic human-limited carrier approach pilot. Aircraft/vessel tuning comes from briefing.carrierPilot. */
export function createPilot() {
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const read = sensor => sensor?.status === 'available' && Number.isFinite(sensor.mean) ? sensor.mean : null;
  let phase, previousCenterline, previousRoll, previousPitch, previousRange, centerRate, closureMs, heightM, config, dt, command;

  function reset(briefing = {}) {
    phase = 'approach';
    previousCenterline = previousRoll = previousPitch = previousRange = null;
    closureMs = heightM = null;
    centerRate = 0;
    const tuning = briefing.carrierPilot ?? {};
    config = {
      approachKnots: Number.isFinite(briefing.recommendedSpeeds?.approachKnots) ? briefing.recommendedSpeeds.approachKnots : 140,
      rampRangeM: Number.isFinite(tuning.rampRangeM) ? tuning.rampRangeM : 120,
      // The glide path ends this far past the ramp, inside the arrestor zone.
      aimPastRampM: Number.isFinite(tuning.aimPastRampM) ? tuning.aimPastRampM : 60,
      glideslopeDeg: Number.isFinite(tuning.glideslopeDeg) ? tuning.glideslopeDeg : 3.5,
      maxBankDeg: Number.isFinite(tuning.maxBankDeg) ? tuning.maxBankDeg : 7,
      centerlineGain: Number.isFinite(tuning.centerlineGain) ? tuning.centerlineGain : 0.12,
      centerRateGain: Number.isFinite(tuning.centerRateGain) ? tuning.centerRateGain : 0.9,
      headingGain: Number.isFinite(tuning.headingGain) ? tuning.headingGain : 0.08,
      // Sink target near the ramp when no glide guidance was ever received.
      rampSinkFpm: Number.isFinite(tuning.rampSinkFpm) ? tuning.rampSinkFpm : -60,
      rolloutBrake: Number.isFinite(tuning.rolloutBrake) ? tuning.rolloutBrake : 0.8,
      throttleBase: Number.isFinite(tuning.throttleBase) ? tuning.throttleBase : 0.5,
    };
    dt = Number.isFinite(briefing.decisionPeriodSeconds) && briefing.decisionPeriodSeconds > 0
      ? briefing.decisionPeriodSeconds : 0.2;
    command = { elevator: 0, aileron: 0, rudder: 0, throttle: config.throttleBase, brakes: 0 };
  }
  reset();

  return {
    reset,
    onTick(observation) {
      const instruments = observation?.instruments ?? {};
      const nav = observation?.navigation ?? {};
      const ias = read(instruments.iasKnots);
      const vsi = read(instruments.vsiFpm);
      const radioAltFt = read(instruments.radioAltFt);
      const roll = read(instruments.rollDeg);
      const pitch = read(instruments.pitchDeg);
      const centerline = read(nav.centerlineOffsetM);
      const headingError = read(nav.headingErrorDeg);
      const rangeToRamp = read(nav.rangeToRampM);
      const glideError = read(nav.glideSlopeErrorDeg);
      const wow = observation?.feedback?.weightOnWheels;

      if (wow?.status === 'available' && wow.value === true) phase = 'rollout';
      if ([ias, vsi, radioAltFt, roll, pitch, centerline].some(value => value === null)) {
        return { ...command, throttle: phase === 'rollout' ? 0 : command.throttle, brakes: phase === 'rollout' ? config.rolloutBrake : 0 };
      }

      const measuredCenterRate = previousCenterline === null ? 0 : clamp((centerline - previousCenterline) / dt, -12, 12);
      centerRate += (measuredCenterRate - centerRate) * (1 - Math.exp(-dt / 0.6));
      previousCenterline = centerline;
      const measuredRollRate = read(instruments.rollRateDegS);
      const measuredPitchRate = read(instruments.pitchRateDegS);
      const rollRate = clamp(measuredRollRate ?? (previousRoll === null ? 0 : (roll - previousRoll) / dt), -40, 40);
      const pitchRate = clamp(measuredPitchRate ?? (previousPitch === null ? 0 : (pitch - previousPitch) / dt), -20, 20);
      previousRoll = roll; previousPitch = pitch;

      if (phase === 'rollout') {
        command = {
          elevator: clamp(-pitch * 0.08 - pitchRate * 0.04, -0.4, 0.2),
          aileron: clamp(-roll * 0.05 - rollRate * 0.01, -0.25, 0.25),
          rudder: clamp(-headingError * 0.02, -0.25, 0.25),
          throttle: 0,
          brakes: config.rolloutBrake,
        };
        return { ...command };
      }

      if (Number.isFinite(rangeToRamp) && rangeToRamp < config.rampRangeM) phase = 'ramp';
      const centerTargetBank = clamp(-centerline * config.centerlineGain - centerRate * config.centerRateGain - headingError * config.headingGain, -config.maxBankDeg, config.maxBankDeg);
      // Vertical guidance flies a deck-relative glide path to an aim point past the ramp.
      // Closure is deck-relative: airspeed overstates it by the ship's speed and wind over deck.
      const gamma = config.glideslopeDeg * Math.PI / 180;
      const airspeedMs = ias * 0.514444;
      if (Number.isFinite(rangeToRamp) && rangeToRamp > 1 && Number.isFinite(previousRange) && previousRange > 1) {
        const measuredClosure = clamp((previousRange - rangeToRamp) / dt, airspeedMs * 0.3, airspeedMs * 1.2);
        closureMs = closureMs === null ? airspeedMs : closureMs + (measuredClosure - closureMs) * (1 - Math.exp(-dt / 2));
      }
      previousRange = rangeToRamp;
      const closure = closureMs ?? airspeedMs;
      // Carrier perception reports the elevation angle above the ramp minus 3.5 deg,
      // so decode height above the deck, then carry it on the VSI once guidance expires.
      const measuredHeightM = Number.isFinite(glideError) && Number.isFinite(rangeToRamp)
        ? Math.tan((glideError + 3.5) * Math.PI / 180) * rangeToRamp : null;
      if (heightM === null) heightM = measuredHeightM;
      else {
        heightM += vsi / 196.85 * dt;
        if (measuredHeightM !== null) heightM += (measuredHeightM - heightM) * 0.2;
      }
      const pathVz = -Math.tan(gamma) * closure;
      let targetVsi;
      if (heightM === null) {
        targetVsi = phase === 'ramp' ? config.rampSinkFpm : pathVz * 196.85;
      } else {
        const pathErrorM = heightM - (Math.max(0, rangeToRamp ?? 0) + config.aimPastRampM) * Math.tan(gamma);
        // Near the ramp a high aircraft must not dive faster than the path rate: landing long beats a hard touchdown.
        const minVz = phase === 'ramp' ? pathVz : pathVz - 2;
        targetVsi = clamp(pathVz - pathErrorM * 0.2, minVz, 0.5) * 196.85;
      }
      const sinkGain = phase === 'ramp' ? 0.00045 : 0.0003375;
      const targetElevator = clamp((targetVsi - vsi) * sinkGain - pitchRate * 0.035, -0.45, 0.55);
      // Smooth corrections on final while retaining immediate pitch control over the ramp.
      const elevatorResponse = phase === 'ramp' ? 1 : 1 - Math.exp(-dt / 0.25);
      command = {
        elevator: command.elevator + (targetElevator - command.elevator) * elevatorResponse,
        aileron: clamp(centerTargetBank * 0.05 - roll * 0.04 - rollRate * 0.012, -0.3, 0.3),
        rudder: 0,
        throttle: clamp(config.throttleBase + (config.approachKnots - ias) * 0.02, 0.1, 0.9),
        brakes: 0,
      };
      return { ...command };
    },
  };
}

export const carrierApproachPilotSource = `// Generic human-limited carrier approach pilot.\nexport ${createPilot.toString()}\n`;
export const carrierLandingPilotSource = carrierApproachPilotSource;
