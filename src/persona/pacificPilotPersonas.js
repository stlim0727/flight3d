/**
 * Declarative WWII carrier-pilot personas.
 *
 * Aircraft performance lives in `aircraftPerformance`; pilot limitations live
 * only in `pilots`. A persona must never alter mass, drag, thrust, lift,
 * control-surface authority, or damage; it chooses inputs from observations.
 */

function freeze(value) {
  if (Array.isArray(value)) {
    for (const item of value) freeze(item);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
  }
  return Object.freeze(value);
}

const F6F_PERFORMANCE = freeze({
  id: 'f6f-hellcat',
  displayName: 'Grumman F6F Hellcat',
  variant: 'F6F-3 (Midway era)',
  massKg: { empty: 4101, loaded: 5528, maximum: 6000 },
  wingAreaM2: 31,
  wingspanM: 13.06,
  lengthM: 10.24,
  engine: {
    model: 'Pratt & Whitney R-2800-10 Double Wasp',
    takeoffHp: 2000,
    militaryRatingHp: 1650,
    militaryRatedAltitudeM: 7163,
  },
  performance: {
    maxSpeedKts: { seaLevel: 274, criticalAltitude: 330, criticalAltitudeM: 7163 },
    climbMps: { initial: 14.8, at6500M: 9.5 },
    serviceCeilingM: 11430,
    cruiseKts: 145,
    stallKts: { clean: 84, landing: 70 },
    normalRangeKm: 1755,
  },
  sources: [
    'Naval Air Museum / Smithsonian F6F-3 specification: 376 mph at 23,400 ft, 168 mph cruise, 15,413 lb gross, 2,000 hp',
    'WWII Aircraft Performance F6F-3 trial summaries: 379.5 mph at critical altitude, 2,900 ft/min initial climb, 37,000 ft service ceiling',
    'A&AEE Boscombe Down F6F trial: 2,260 ft/min in main supercharger at 5,400 ft and 1,880 ft/min at 20,500 ft; used for the 6,500 m figure',
  ],
});

const A6M2_PERFORMANCE = freeze({
  id: 'a6m2-zero',
  displayName: 'Mitsubishi A6M2 Model 21',
  variant: 'A6M2b (Midway era)',
  massKg: { empty: 1680, loaded: 2410, maximum: 2796 },
  wingAreaM2: 22.44,
  wingspanM: 12,
  lengthM: 9.06,
  engine: {
    model: 'Nakajima NK1C Sakae 12',
    takeoffHp: 940,
    militaryRatingHp: 950,
    militaryRatedAltitudeM: 4550,
  },
  performance: {
    maxSpeedKts: { seaLevel: 236, criticalAltitude: 288, criticalAltitudeM: 4550 },
    climbMps: { initial: 14.1, at6000M: 13.4, capturedTestInitial: 11.3 },
    serviceCeilingM: 10300,
    cruiseKts: 180,
    stallKts: { clean: 78, landing: 65 },
    normalRangeKm: 1867,
  },
  sources: [
    'A6M2 Model 21 published specifications: 533.4 km/h at 4,300 m, 925 hp Sakae 12, 2,410 kg loaded, 22.44 m² wing',
    'Captured-aircraft performance summaries: approximately 525 km/h near 4,900 m; values vary by production modification and test source',
    'Pearl Harbor Aviation Museum analysis: captured Model 21 test data gives 326 mph at 16,000 ft and 270 mph at sea level; 317–332 mph is the credible documented band',
  ],
});

const CARRIER_USN = freeze({
  id: 'usn-carrier-pilot',
  label: 'USN carrier pilot (1943 F6F)',
  experience: 'trained',
  task: 'carrier-ops',
  reactionSec: { nominal: 0.45, startleMaximum: 1.1 },
  perception: { opticalRangeM: 5500, opticalBearingErrorDeg: 2.2, contactTtlSec: 1.2 },
  control: {
    bankLimitDeg: 55, loadLimitG: 6.5, pitchRateLimitDegS: 18,
    smoothSeconds: 0.25, vibrationRms: 0.035,
  },
  procedure: [
    'Break to the carrier pattern only on marshal clearance',
    'Maintain interval and landing-configuration discipline in the groove',
    'Wave off on unstable glidepath, hook, or deck abnormality',
  ],
  limits: ['No night carrier qualification in the first release', 'No automatic recovery from a bolter'],
});

const SQUADRON_USN = freeze({
  id: 'usn-squadron-pilot',
  label: 'USN division leader (F6F)',
  experience: 'competent-formation-leader',
  task: 'squadron-ops',
  reactionSec: { nominal: 0.55, startleMaximum: 1.3 },
  perception: { opticalRangeM: 6500, opticalBearingErrorDeg: 2.8, contactTtlSec: 1.5 },
  control: {
    bankLimitDeg: 50, loadLimitG: 6.0, pitchRateLimitDegS: 16,
    smoothSeconds: 0.35, vibrationRms: 0.03,
  },
  procedure: [
    'Keep the division inside visual range',
    'Issue defensive turn and rejoin calls before committing to a pursuit',
    'Do not fire across the tail of a friendly aircraft',
  ],
  limits: ['No datalink; calls are delayed by radio and visual recognition time'],
});

const DOGFIGHT_USN = freeze({
  id: 'usn-dogfight-pilot',
  label: 'USN fighter pilot (F6F)',
  experience: 'competent',
  task: 'dogfight',
  reactionSec: { nominal: 0.5, startleMaximum: 1.2 },
  perception: { opticalRangeM: 5000, opticalBearingErrorDeg: 3.0, contactTtlSec: 1.2 },
  control: {
    bankLimitDeg: 60, loadLimitG: 7.0, pitchRateLimitDegS: 20,
    smoothSeconds: 0.2, vibrationRms: 0.04,
  },
  procedure: [
    'Exploit speed and dive performance; avoid a sustained low-speed turning fight with A6M2',
    'Use short centerline bursts inside 500 m and disengage after the pass',
    'Maintain visual lookout before and after the firing pass',
  ],
  limits: ['No all-aspect missile, helmet cueing, or hidden-target knowledge'],
});

const CARRIER_IJN = freeze({
  id: 'ijn-carrier-pilot',
  label: 'IJN carrier pilot (A6M2)',
  experience: 'trained',
  task: 'carrier-ops',
  reactionSec: { nominal: 0.5, startleMaximum: 1.15 },
  perception: { opticalRangeM: 5000, opticalBearingErrorDeg: 2.5, contactTtlSec: 1.1 },
  control: {
    bankLimitDeg: 50, loadLimitG: 5.5, pitchRateLimitDegS: 17,
    smoothSeconds: 0.28, vibrationRms: 0.04,
  },
  procedure: [
    'Maintain chassis-neutral approach and conservative deck-angle limits',
    'Hold formation through the carrier break',
    'Wave off for unstable sink rate or missing hook',
  ],
  limits: ['No night carrier qualification in the first release', 'No automatic recovery from a bolter'],
});

const SQUADRON_IJN = freeze({
  id: 'ijn-squadron-pilot',
  label: 'IJN shotai leader (A6M2)',
  experience: 'highly-trained-formation-leader',
  task: 'squadron-ops',
  reactionSec: { nominal: 0.45, startleMaximum: 1.1 },
  perception: { opticalRangeM: 6000, opticalBearingErrorDeg: 2.0, contactTtlSec: 1.6 },
  control: {
    bankLimitDeg: 55, loadLimitG: 5.5, pitchRateLimitDegS: 17,
    smoothSeconds: 0.3, vibrationRms: 0.035,
  },
  procedure: [
    'Keep the three-aircraft shotai tight and mutually supporting',
    'Use hand/radio signals with recognition delay',
    'Prefer coordinated turns that preserve the flight leader’s visual reference',
  ],
  limits: ['No datalink; signals require visual confirmation'],
});

const DOGFIGHT_IJN = freeze({
  id: 'ijn-dogfight-pilot',
  label: 'IJN fighter pilot (A6M2)',
  experience: 'highly-trained',
  task: 'dogfight',
  reactionSec: { nominal: 0.4, startleMaximum: 1.0 },
  perception: { opticalRangeM: 5500, opticalBearingErrorDeg: 2.0, contactTtlSec: 1.4 },
  control: {
    bankLimitDeg: 65, loadLimitG: 6.5, pitchRateLimitDegS: 19,
    smoothSeconds: 0.18, vibrationRms: 0.035,
  },
  procedure: [
    'Use superior low-speed turn radius to force an overshoot',
    'Bring 20 mm cannon into range before spending energy in a vertical maneuver',
    'Avoid a high-speed head-on pass with F6F unless formation support is present',
  ],
  limits: ['No radar, no all-aspect missile, and no hidden-target knowledge'],
});

export const AIRCRAFT_PERFORMANCE = freeze({
  'f6f-hellcat': F6F_PERFORMANCE,
  'a6m2-zero': A6M2_PERFORMANCE,
});

export const PILOT_PERSONAS = freeze({
  'usn-carrier': CARRIER_USN,
  'usn-squadron': SQUADRON_USN,
  'usn-dogfight': DOGFIGHT_USN,
  'ijn-carrier': CARRIER_IJN,
  'ijn-squadron': SQUADRON_IJN,
  'ijn-dogfight': DOGFIGHT_IJN,
});

export const PERSONA_PROFILES = freeze({
  'f6f-carrier': freeze({ aircraftId: 'f6f-hellcat', personaId: 'usn-carrier' }),
  'f6f-squadron': freeze({ aircraftId: 'f6f-hellcat', personaId: 'usn-squadron' }),
  'f6f-dogfight': freeze({ aircraftId: 'f6f-hellcat', personaId: 'usn-dogfight' }),
  'a6m2-carrier': freeze({ aircraftId: 'a6m2-zero', personaId: 'ijn-carrier' }),
  'a6m2-squadron': freeze({ aircraftId: 'a6m2-zero', personaId: 'ijn-squadron' }),
  'a6m2-dogfight': freeze({ aircraftId: 'a6m2-zero', personaId: 'ijn-dogfight' }),
});

export function resolvePersonaProfile(id) {
  const profile = PERSONA_PROFILES[id];
  if (!profile) return null;
  return freeze({
    id,
    ...profile,
    aircraft: AIRCRAFT_PERFORMANCE[profile.aircraftId],
    pilot: PILOT_PERSONAS[profile.personaId],
  });
}

export function resolvePersonaIds({ aircraftId, task } = {}) {
  return Object.keys(PERSONA_PROFILES)
    .filter(id => (!aircraftId || PERSONA_PROFILES[id].aircraftId === aircraftId)
      && (!task || PILOT_PERSONAS[PERSONA_PROFILES[id].personaId].task === task));
}

// Adapter for immutable scenario pins published before inline pilot profiles.
export function legacyFormationPilotProfile(formation) {
  if (typeof formation?.pilotPersonaId !== 'string') return null;
  const profile = resolvePersonaProfile(formation.pilotPersonaId);
  if (profile?.pilot?.task !== 'dogfight' || profile.aircraftId !== formation.aircraftId) return null;
  const extension = profile.id === 'f6f-dogfight' ? {
    stallFactor: 1.55, lostContactRangeM: 1000, durationSec: 5, speedOffsetMps: 18, bankLimitDeg: 25,
  } : undefined;
  const { reactionSec, perception, control } = profile.pilot;
  return {
    stallSpeedKnots: profile.aircraft.performance.stallKts.clean, reactionSec, perception, control,
    guidance: extension
      ? { pursuitSpeedOffsetMps: 12, searchSpeedOffsetMps: 0, cruiseStallFactor: 0, closingStallFactor: 1.8, extension }
      : { pursuitSpeedOffsetMps: -8, searchSpeedOffsetMps: -8, cruiseStallFactor: 1.65, closingStallFactor: 1.65 },
  };
}
