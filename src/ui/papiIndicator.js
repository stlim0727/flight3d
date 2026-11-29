const DEG = Math.PI / 180;
const METRES_PER_FT = 0.3048;

export const PAPI_LIGHTS = Object.freeze(['white', 'white', 'red', 'red']);
export const PAPI_APPROACH_MIN_M = 556;
export const PAPI_APPROACH_MAX_M = 11112;
export const PAPI_MAX_CROSS_TRACK_M = 300;
export const PAPI_MAX_HEADING_ERROR_DEG = 30;
export const PAPI_MIN_GLIDESLOPE_ERROR_FT = -300;
export const PAPI_MAX_GLIDESLOPE_ERROR_FT = 600;

const finite = Number.isFinite;
const wrapSignedDegrees = value => ((value + 180) % 360 + 360) % 360 - 180;

/**
 * Visual PAPI state for the top telemetry strip. Returns null outside a
 * recognisable final approach so the indicator never suggests guidance when
 * the active region has no published approach geometry.
 */
export function papiIndicator(approach, state) {
  if (!approach || !approach.threshold || !state || state.onGround === true) return null;
  // A zero glideslope marks an unguided visual entry (e.g. a summit close pass),
  // not a runway whose four-box PAPI can provide guidance.
  if (!(approach.gsAngleDeg > 0)) return null;
  const { x, z, altitudeFt, headingDeg } = state;
  if (![x, z, altitudeFt, headingDeg, approach.headingDeg, approach.elevationFt, approach.gsAngleDeg].every(finite)) return null;

  const course = approach.headingDeg * DEG;
  const dx = x - approach.threshold.x;
  const dz = z - approach.threshold.z;
  // Before the threshold is the negative projection onto the inbound course.
  const distanceM = -(dx * Math.sin(course) + dz * -Math.cos(course));
  if (distanceM < PAPI_APPROACH_MIN_M || distanceM > PAPI_APPROACH_MAX_M) return null;

  const crossTrackM = dx * Math.cos(course) + dz * Math.sin(course);
  if (Math.abs(crossTrackM) > PAPI_MAX_CROSS_TRACK_M) return null;

  const headingErrorDeg = wrapSignedDegrees(headingDeg - approach.headingDeg);
  if (Math.abs(headingErrorDeg) > PAPI_MAX_HEADING_ERROR_DEG) return null;

  const glideslopeAltitudeFt = approach.elevationFt
    + Math.tan(approach.gsAngleDeg * DEG) * distanceM / METRES_PER_FT;
  const glideslopeErrorFt = altitudeFt - glideslopeAltitudeFt;
  if (glideslopeErrorFt < PAPI_MIN_GLIDESLOPE_ERROR_FT
    || glideslopeErrorFt > PAPI_MAX_GLIDESLOPE_ERROR_FT) return null;

  // Match the runway PAPI angle exactly: height above field elevation over
  // distance from the aircraft to the published threshold.
  const papiAltitudeM = (altitudeFt - approach.elevationFt) * METRES_PER_FT;
  const lightAngleDeg = Math.atan2(papiAltitudeM, distanceM) / DEG;
  const thresholds = [approach.gsAngleDeg + 0.5, approach.gsAngleDeg + 0.2,
    approach.gsAngleDeg - 0.2, approach.gsAngleDeg - 0.5];
  const lights = thresholds.map(threshold => lightAngleDeg >= threshold ? 'white' : 'red');
  return {
    lights,
    whiteCount: lights.filter(light => light === 'white').length,
    distanceM,
    glideslopeErrorFt,
    crossTrackM,
  };
}
