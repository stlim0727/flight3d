/** Calibratable carrier approach mission manifest. Values are tuning candidates
 * and are overridden by the addon-supplied pilot profile. */
const base = {
  rulesVersion: 'carrier-mission-v1',
  type: 'carrier-landing',
  id: 'carrier-landing-v1',
  aircraftId: 'F6F',
  physicsHz: 120,
  decisionPeriodTicks: 24,
  environmentProfile: 'mild-disturbance-v1',
  deckHeadingDeg: 270,
  deckSpeedKnots: 22,
  deckHeightM: 16.5,
  deckLengthM: 245,
  deckWidthM: 26.2,
  arrestorZone: { minZ: 45, maxZ: 105 },
  approachStart: { rangeM: 1200, altitudeAboveDeckM: 75.5, iasKnots: 135, glideslopeDeg: 3.5 },
  rampRangeM: 120,
  timeoutSeconds: 120,
  carrierPilot: { rampRangeM: 120, glideslopeDeg: 3.5, maxBankDeg: 7, centerlineGain: 0.12, centerRateGain: 0.9, headingGain: 0.08, rolloutBrake: 0.8 },
  recommendedSpeeds: { approachKnots: 135 },
};

export function createCarrierMissionManifest(overrides = {}) {
  const manifest = structuredClone(base);
  Object.assign(manifest, structuredClone(overrides));
  validateCarrierMissionManifest(manifest);
  return manifest;
}

export function validateCarrierMissionManifest(m) {
  const required = ['deckHeadingDeg', 'deckSpeedKnots', 'deckHeightM', 'deckLengthM', 'deckWidthM',
    'approachStart', 'carrierPilot', 'recommendedSpeeds'];
  if (!m || m.type !== 'carrier-landing' || m.physicsHz !== 120 || m.decisionPeriodTicks !== 24
    || required.some(key => m[key] === undefined)) throw new TypeError('Invalid carrier mission manifest');
  const numeric = [m.deckHeadingDeg, m.deckSpeedKnots, m.deckHeightM, m.deckLengthM, m.deckWidthM,
    m.approachStart.rangeM, m.approachStart.altitudeAboveDeckM, m.approachStart.iasKnots,
    m.approachStart.glideslopeDeg, m.recommendedSpeeds.approachKnots];
  if (numeric.some(value => !Number.isFinite(value))) throw new TypeError('Invalid carrier mission numeric');
  if (!m.arrestorZone || !Number.isFinite(m.arrestorZone.minZ) || !Number.isFinite(m.arrestorZone.maxZ)
    || m.arrestorZone.minZ >= m.arrestorZone.maxZ) throw new TypeError('Invalid arrestor zone');
  return m;
}
