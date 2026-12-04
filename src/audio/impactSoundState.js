/**
 * Maps collision and body-contact data to impact sound cues. Pure functions so
 * the mapping is testable without Web Audio; the same contact data drives the
 * slide dust, water spray and crash particles.
 */

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const finite = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
const smoothstep = (edge0, edge1, x) => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** A light single striking at 65 m/s is severity 1, as in the crash visuals. */
export const IMPACT_REFERENCE_SPEED_MPS = 65;
const KNOTS_PER_MPS = 1.94384;
/** Sliding below this speed is silent, so resting contact makes no scrape. */
const SCRAPE_MIN_SPEED_MPS = 0.3;
/** Body-patch load (N) at which a scrape is fully pressed into the surface. */
const SCRAPE_FULL_LOAD_N = 8000;

const STRUCTURE_TYPES = new Set(['BUILDING', 'TOWER', 'SHIP', 'AIRCRAFT']);

/** Same impact speed the explosion effect uses: the larger of the velocity and reported speed. */
export function impactSpeedMps(crashResult, velocity) {
  const vx = finite(velocity?.x), vy = finite(velocity?.y), vz = finite(velocity?.z);
  const fromVelocity = Math.hypot(vx, vy, vz);
  return Math.max(fromVelocity, finite(crashResult?.speedKnots) / KNOTS_PER_MPS);
}

/** Impact severity from speed, about 0.15 (a crawl) to 2 (a heavy, fast strike). */
export function impactSeverity(speedMps) {
  return clamp(finite(speedMps) / IMPACT_REFERENCE_SPEED_MPS, 0.15, 2);
}

/** Sound surface and severity for a crash, from the collision result the visuals use. */
export function crashImpactCue(crashResult, velocity) {
  const type = crashResult?.type;
  const surface = type === 'WATER' ? 'water'
    : type === 'TREE' ? 'tree'
      : STRUCTURE_TYPES.has(type) ? 'structure'
        : type === 'AIR' ? 'air' : 'ground';
  return { surface, severity: impactSeverity(impactSpeedMps(crashResult, velocity)) };
}

/** Water entry: a steeper sink slaps harder than the same speed skimming the surface. */
export function waterImpactSeverity(velocity) {
  const vx = finite(velocity?.x), vy = finite(velocity?.y), vz = finite(velocity?.z);
  const horizontal = Math.hypot(vx, vz);
  const sink = Math.max(0, -vy);
  return impactSeverity(horizontal + 2.5 * sink);
}

/**
 * Continuous scrape from the solver's body contacts: loudness follows the
 * fastest sliding patch and how hard the patches press; soil dulls the tone.
 * Writes into `out` so the 120 Hz substep does not allocate.
 */
export function bodyScrapeState(bodyContacts, groundRoughness = 0, out = {}) {
  let speed = 0;
  let load = 0;
  const count = bodyContacts?.length ?? 0;
  for (let i = 0; i < count; i++) {
    const contact = bodyContacts[i];
    speed = Math.max(speed, finite(contact?.speed));
    load += Math.max(0, finite(contact?.load));
  }
  const soil = clamp(finite(groundRoughness), 0, 1);
  const sliding = count > 0 ? smoothstep(SCRAPE_MIN_SPEED_MPS, 1.5, speed) : 0;
  const pressed = 0.25 + 0.75 * clamp(load / SCRAPE_FULL_LOAD_N, 0, 1);
  out.contacts = count;
  out.speed = count > 0 ? speed : 0;
  out.soil = soil;
  out.level = sliding * pressed * clamp(0.3 + speed / 25, 0, 1.2);
  return out;
}

/** Structural failure loudness from a gear or body damage state change. */
export function structuralSnapSeverity(event) {
  switch (event?.state) {
    case 'collapsed': return 1.0;
    case 'failed': return 1.3;
    case 'damaged': return event.type === 'gearDamage' ? 0.55 : 0.7;
    default: return 0;
  }
}

/** First touch of a body patch: knock loudness from the hardest closing speed (m/s). */
export function bodyContactKnockSeverity(contacts) {
  let sink = 0;
  for (const contact of contacts ?? []) sink = Math.max(sink, finite(contact?.sinkRate));
  return clamp(0.2 + sink / 3, 0.2, 2);
}
