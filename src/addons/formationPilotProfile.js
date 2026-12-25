const PROFILE_RANGES = {
  stallSpeedKnots: [1, 400],
  reactionSec: { nominal: [0, 10], startleMaximum: [0, 10] },
  perception: { opticalRangeM: [1, 30000], opticalBearingErrorDeg: [0, 45], contactTtlSec: [0.2, 30] },
  control: {
    bankLimitDeg: [1, 89], loadLimitG: [1, 12], pitchRateLimitDegS: [1, 180],
    smoothSeconds: [0.01, 10], vibrationRms: [0, 0.2],
  },
  guidance: {
    pursuitSpeedOffsetMps: [-50, 50], searchSpeedOffsetMps: [-50, 50],
    cruiseStallFactor: [0, 3], closingStallFactor: [1, 3],
  },
};
const EXTENSION_RANGES = {
  stallFactor: [1, 3], lostContactRangeM: [0, 10000], durationSec: [0.2, 30],
  speedOffsetMps: [0, 50], bankLimitDeg: [1, 89],
};

function fitsRanges(value, ranges) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(ranges).every(([key, limits]) => {
    if (!Array.isArray(limits)) return fitsRanges(value[key], limits);
    const [min, max] = limits;
    return Number.isFinite(value[key]) && value[key] >= min && value[key] <= max;
  });
}

export function isFormationPilotProfile(profile) {
  return fitsRanges(profile, PROFILE_RANGES)
    && (profile.visualTactic === undefined || ['visual-only', 'visual-engage', 'thach-weave'].includes(profile.visualTactic))
    && profile.reactionSec.startleMaximum >= profile.reactionSec.nominal
    && (profile.gunnery?.firstPassRangeM === undefined
      || fitsRanges(profile.gunnery, { firstPassRangeM: [100, 650] }))
    && (profile.gunnery?.ballisticFireGate === undefined || typeof profile.gunnery.ballisticFireGate === 'boolean')
    && (profile.gunnery?.predictiveBurst === undefined || typeof profile.gunnery.predictiveBurst === 'boolean')
    && (profile.guidance.extension === undefined || fitsRanges(profile.guidance.extension, EXTENSION_RANGES));
}
