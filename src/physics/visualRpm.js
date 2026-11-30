/**
 * Shaft-speed mapping shared by piston audio, propeller visuals and turbofan
 * fan visuals. Engine telemetry carries normalized N1 (percent of rated speed),
 * so each visual system must convert it with the same physical RPM envelope
 * instead of an arbitrary animation constant.
 */

const clamp01 = value => Math.max(0, Math.min(1, value));

/**
 * Piston RPM estimated from normalized N1. Below idle the shaft winds down to
 * zero; between idle and redline the mapping is linear, matching the audio
 * mapping in pistonSoundState.
 */
export function pistonRpmFromN1(n1, {
  idleN1 = 25,
  maxN1 = 100,
  idleRpm = 700,
  maxRpm = 2700,
} = {}) {
  const speed = Number.isFinite(n1) ? Math.max(0, n1) : idleN1;
  if (speed < idleN1) return idleRpm * speed / idleN1;
  return idleRpm + clamp01((speed - idleN1) / Math.max(1, maxN1 - idleN1)) * (maxRpm - idleRpm);
}

/**
 * Turbofan fan RPM. N1 is defined as a percentage of the fan's rated speed:
 * the CFM56-7B's 100% N1 redline is 5,380 rpm.
 */
export function fanRpmFromN1(n1, { maxN1 = 100, maxRpm = 5380 } = {}) {
  const speed = Number.isFinite(n1) ? Math.max(0, n1) : 0;
  return speed / Math.max(1, maxN1) * maxRpm;
}

export function rpmToRadPerSec(rpm) {
  return rpm * Math.PI / 30;
}

export function rpmToDegPerSec(rpm) {
  return rpm * 6;
}
