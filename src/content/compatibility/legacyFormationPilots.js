// Frozen profiles for legacy manifests that lack inline formation pilot tuning.
const LEGACY_PROFILES = new Map(Object.entries({
  "f6f-dogfight": {
    "aircraftId": "f6f-hellcat",
    "stallSpeedKnots": 84,
    "reactionSec": {
      "nominal": 0.5,
      "startleMaximum": 1.2
    },
    "perception": {
      "opticalRangeM": 5000,
      "opticalBearingErrorDeg": 3,
      "contactTtlSec": 1.2
    },
    "control": {
      "bankLimitDeg": 60,
      "loadLimitG": 7,
      "pitchRateLimitDegS": 20,
      "smoothSeconds": 0.2,
      "vibrationRms": 0.04
    },
    "guidance": {
      "pursuitSpeedOffsetMps": 12,
      "searchSpeedOffsetMps": 0,
      "cruiseStallFactor": 0,
      "closingStallFactor": 1.8,
      "extension": {
        "stallFactor": 1.55,
        "lostContactRangeM": 1000,
        "durationSec": 5,
        "speedOffsetMps": 18,
        "bankLimitDeg": 25
      }
    }
  },
  "a6m2-dogfight": {
    "aircraftId": "a6m2-zero",
    "stallSpeedKnots": 78,
    "reactionSec": {
      "nominal": 0.4,
      "startleMaximum": 1
    },
    "perception": {
      "opticalRangeM": 5500,
      "opticalBearingErrorDeg": 2,
      "contactTtlSec": 1.4
    },
    "control": {
      "bankLimitDeg": 65,
      "loadLimitG": 6.5,
      "pitchRateLimitDegS": 19,
      "smoothSeconds": 0.18,
      "vibrationRms": 0.035
    },
    "guidance": {
      "pursuitSpeedOffsetMps": -8,
      "searchSpeedOffsetMps": -8,
      "cruiseStallFactor": 1.65,
      "closingStallFactor": 1.65
    }
  },
  "d3a1-val-bomber": {
    "aircraftId": "d3a1-val",
    "pilotKind": "bomber",
    "stallSpeedKnots": 72,
    "control": {
      "bankLimitDeg": 50, "loadLimitG": 5, "pitchRateLimitDegS": 15,
      "smoothSeconds": 0.22, "vibrationRms": 0.02
    },
    "dive": {
      "startRangeM": [700, 5200], "releaseRangeM": [200, 900],
      "releaseAltitudeM": [100, 450], "minimumAltitudeM": [80, 300],
      "diveAngleDeg": [15, 60], "speedStallFactor": [1.2, 2.4]
    }
  }
}));

export function legacyFormationPilotProfile(formation) {
  const profile = LEGACY_PROFILES.get(formation?.pilotPersonaId);
  return profile && profile.aircraftId === formation.aircraftId ? structuredClone(profile) : null;
}
