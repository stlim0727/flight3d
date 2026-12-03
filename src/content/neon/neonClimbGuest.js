// Kept as source text so the bundled routine executes only inside QuickJS.
export const NEON_CLIMB_GUEST = `
export function create() { return {}; }
export function step(_handle, _tick, observation) {
  if (!observation.onGround || !Number.isFinite(observation.iasKnots)
    || observation.iasKnots < 0 || observation.iasKnots > 20) return null;
  return { iasKnots: 175, climbRateMps: 10 };
}
export function event() { return null; }
export function snapshot() { return {}; }
export function restore() {}
export function dispose() {}
`;
