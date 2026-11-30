/** Human-limited F6F carrier recovery pilot. Self-contained for Arena Blob loading. */
export function createPilot() {
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const read = sensor => sensor?.status === 'available' && Number.isFinite(sensor.mean) ? sensor.mean : null;
  let phase, previousCenterline, previousRoll, previousPitch, centerRate, approachKnots, dt, command;

  function reset(briefing = {}) {
    phase = 'groove';
    previousCenterline = previousRoll = previousPitch = null;
    centerRate = 0;
    approachKnots = Number.isFinite(briefing.recommendedSpeeds?.approachKnots)
      ? briefing.recommendedSpeeds.approachKnots : 135;
    dt = Number.isFinite(briefing.decisionPeriodSeconds) && briefing.decisionPeriodSeconds > 0
      ? briefing.decisionPeriodSeconds : 0.2;
    command = { elevator: 0, aileron: 0, rudder: 0, throttle: 0.55, brakes: 0 };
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
        return { ...command, throttle: phase === 'rollout' ? 0 : command.throttle, brakes: phase === 'rollout' ? 0.8 : 0 };
      }

      const measuredCenterRate = previousCenterline === null ? 0 : clamp((centerline - previousCenterline) / dt, -12, 12);
      centerRate += (measuredCenterRate - centerRate) * (1 - Math.exp(-dt / 0.6));
      previousCenterline = centerline;
      const rollRate = previousRoll === null ? 0 : clamp((roll - previousRoll) / dt, -40, 40);
      const pitchRate = previousPitch === null ? 0 : clamp((pitch - previousPitch) / dt, -20, 20);
      previousRoll = roll; previousPitch = pitch;

      if (phase === 'rollout') {
        command = {
          elevator: clamp(-pitch * 0.08 - pitchRate * 0.04, -0.4, 0.2),
          aileron: clamp(-roll * 0.05 - rollRate * 0.01, -0.25, 0.25),
          rudder: clamp(-headingError * 0.02, -0.25, 0.25),
          throttle: 0,
          brakes: 0.8,
        };
        return { ...command };
      }

      if (Number.isFinite(rangeToRamp) && rangeToRamp < 120) phase = 'ramp';
      const centerTargetBank = clamp(-centerline * 0.12 - centerRate * 0.9 - headingError * 0.08, -7, 7);
      const glideVz = Number.isFinite(glideError)
        ? -Math.tan((3 + glideError) * Math.PI / 180) * ias * 0.514444
        : -3.5;
      const targetVsi = phase === 'ramp' ? -60 : clamp(glideVz * 196.85, -650, 100);
      command = {
        elevator: clamp((targetVsi - vsi) * 0.00045 - pitchRate * 0.035, -0.45, 0.55),
        aileron: clamp(centerTargetBank * 0.05 - roll * 0.04 - rollRate * 0.012, -0.3, 0.3),
        rudder: 0,
        throttle: clamp(0.50 + (approachKnots - ias) * 0.02, 0.1, 0.9),
        brakes: 0,
      };
      return { ...command };
    },
  };
}

export const carrierLandingPilotSource = `// Human-limited F6F carrier recovery pilot.\nexport ${createPilot.toString()}\n`;
