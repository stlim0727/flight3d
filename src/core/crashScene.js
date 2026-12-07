import { aftermathSeed, classifyImpactSurface, seededRandom } from '../effects/CrashAftermath.js';
import { fireDuration, fireSize } from '../effects/crashIgnition.js';

// Breakup spin draws from its own stream of the crash seed.
const BREAKUP_SALT = 0x6b7e11;

/**
 * The crash scene from a crash record: the burst (with the recorded ignition
 * outcome, when there is one), the airframe breaking up where it is drawn,
 * and the aftermath. `triggerCrash` calls it at impact and replay playback
 * from the recorded marker; with the same record and terrain both give the
 * same scene. `seed` falls back to the impact point and `time`.
 */
export function stageCrashScene(sim, crashResult, velocity, { time = 0 } = {}) {
  const seed = Number.isInteger(crashResult.seed) ? crashResult.seed : aftermathSeed(crashResult.point, time);
  const isOnRunway = (x, z) => Boolean(sim.currentAirport?.isOnRunway?.(x, z));
  const surface = sim.crashAftermath ? classifyImpactSurface(crashResult, isOnRunway, sim.currentTerrain) : null;
  const ignited = typeof crashResult.ignited === 'boolean' ? crashResult.ignited : null;
  sim.explosionSystem?.spawnExplosion(crashResult, velocity, {
    ...(sim.crashAftermath ? { persistentFoam: false, snow: surface === 'snow' } : {}),
    ...(ignited === null ? {} : {
      ignited,
      fuel: crashResult.fuel,
      fireDuration: fireDuration(sim.aero?.wingspan),
      fireSize: fireSize(sim.aero?.wingspan),
    }),
  });
  sim.aircraft.triggerCrashVisuals?.(crashResult.type);
  sim.aircraftBreakup?.spawn(sim.aircraft, velocity, { random: seededRandom(seed ^ BREAKUP_SALT) });
  // The fire burns on the fuselage as it slides on.
  if (ignited) sim.explosionSystem?.followWreckage?.(sim.aircraftBreakup?.mainPiece?.object);
  // Foam and skid trails that outlast the burst; stepped with the debris.
  sim.crashAftermath?.begin(crashResult, velocity, {
    seed,
    waterLevel: sim.water?.mesh?.visible ? sim.water.waterLevel : null,
    scale: (sim.aircraftBreakup?.radius ?? 10) / 10,
    isOnRunway,
    terrain: sim.currentTerrain,
  });
}
