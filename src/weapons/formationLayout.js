const DEG_TO_RAD = Math.PI / 180;

export const FORMATION_PATTERNS = Object.freeze([
  'finger-four',
  'v-formation',
  'echelon',
  'line-abreast',
]);

/**
 * Compute local right/back/up offsets (metres) for a formation of `count` aircraft.
 * Index 0 is always the flight leader at (0, 0, 0).
 */
export function computeFormationOffsets(
  count,
  pattern = 'finger-four',
  { lateralSpacingM = 45, trailSpacingM = 35, verticalStepM = 5 } = {},
) {
  const n = Math.max(0, Math.floor(count));
  const offsets = [];
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      offsets.push({ rightM: 0, backM: 0, upM: 0 });
      continue;
    }
    if (pattern === 'v-formation') {
      const rank = Math.ceil(i / 2);
      const side = i % 2 === 1 ? 1 : -1;
      offsets.push({
        rightM: side * rank * lateralSpacingM,
        backM: rank * trailSpacingM,
        upM: 0,
      });
    } else if (pattern === 'echelon') {
      offsets.push({
        rightM: i * lateralSpacingM,
        backM: i * trailSpacingM,
        upM: i * verticalStepM * 0.5,
      });
    } else if (pattern === 'line-abreast') {
      const rank = Math.ceil(i / 2);
      const side = i % 2 === 1 ? 1 : -1;
      offsets.push({
        rightM: side * rank * lateralSpacingM,
        backM: 0,
        upM: 0,
      });
    } else {
      // finger-four: leader (0,0), #2 right-trail (+1,+1), #3 left-trail (-1,+1,+1), #4 far-left (-2,+2,+1)
      if (i === 1) {
        offsets.push({ rightM: lateralSpacingM, backM: trailSpacingM, upM: 0 });
      } else if (i === 2) {
        offsets.push({ rightM: -lateralSpacingM, backM: trailSpacingM, upM: verticalStepM });
      } else if (i === 3) {
        offsets.push({ rightM: -2 * lateralSpacingM, backM: 2 * trailSpacingM, upM: verticalStepM });
      } else {
        const rank = Math.ceil((i - 1) / 2);
        const side = i % 2 === 0 ? 1 : -1;
        offsets.push({
          rightM: side * rank * lateralSpacingM,
          backM: rank * trailSpacingM,
          upM: Math.floor(i / 4) * verticalStepM,
        });
      }
    }
  }
  return offsets;
}

/**
 * Convert formation offsets into Flight3d world coordinates (+x east, +z south,
 * heading 0 = north/-z) with matching initial velocity vectors.
 */
export function formationSlotWorldPositions({
  centerX = 0,
  centerZ = 0,
  altitudeM = 1000,
  headingDeg = 0,
  speedMps = 110,
  count = 4,
  pattern = 'finger-four',
  spacing = {},
} = {}) {
  const rad = (headingDeg * Math.PI) / 180;
  const fx = Math.sin(rad);
  const fz = -Math.cos(rad);
  const rx = Math.cos(rad);
  const rz = Math.sin(rad);
  const offsets = computeFormationOffsets(count, pattern, spacing);
  return offsets.map((offset, index) => ({
    index,
    position: {
      x: centerX + rx * offset.rightM - fx * offset.backM,
      y: altitudeM + offset.upM,
      z: centerZ + rz * offset.rightM - fz * offset.backM,
    },
    velocity: {
      x: fx * speedMps,
      y: 0,
      z: fz * speedMps,
    },
    headingDeg,
  }));
}
