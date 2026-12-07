import { SIM_CONFIG } from '../config/simConfig.js';

export function clampFrameDelta(delta) {
  return Number.isFinite(delta) ? Math.max(0, Math.min(SIM_CONFIG.physics.maxFrameDelta, delta)) : 0;
}

export function stepPhysics(simulation) {
  if (simulation.gameFlow?.state === 'debrief') return;
  // While a pending airport/aircraft swap is applied, the previous flight's pose
  // sits inside the new scenery (e.g. sea level inside Lukla's 2800 m terrain).
  // Integrating it would crash the aircraft before the scenario ever spawns it.
  if (simulation.startingFlight) return;
  if (simulation.devRunner?.blocksPhysics || simulation.demoDirector?.isRestartConfirmOpen) return;
  if (simulation.scenarioSession) {
    simulation.scenarioSession.update('before-physics', simulation.physicsDt);
  } else if (simulation.demoDirector?.isActive) {
    simulation.demoDirector.update(simulation.physicsDt);
  }
  // A scene swap can leave the previous airport's low-altitude pose in place
  // while Lukla's DEM loads. Keep polling the director, but never integrate or
  // collide that stale pose against the new terrain before its spawn is ready.
  if (simulation.currentTerrain?.isLoaded === false || simulation.demoDirector?.waitingForTerrain) return;
  simulation.renderPose.reset(simulation.position, simulation.quaternion);
  simulation.devRunner?.beforePhysics();
  const wasCrashed = simulation.isCrashed;
  simulation.integratePhysics(simulation.physicsDt);
  simulation.updateFlightRecording?.(simulation.physicsDt);
  // A collision at the end of this tick creates debris; only subsequent ticks
  // advance it. Both deterministic stepping and rendered frames share this clock.
  if (wasCrashed && simulation.isCrashed) advanceCrashScene(simulation);
  simulation.devRunner?.afterPhysics(simulation.physicsDt);
}

/**
 * One fixed step of a crash scene: the debris, then the aftermath that samples
 * it, so its marks do not depend on how a deterministic request is split.
 * Replay playback (#1383) steps a staged crash with the same function.
 */
export function advanceCrashScene(simulation, present = cues => simulation.presentDebrisContacts?.(cues), dt = simulation.physicsDt) {
  const waterLevel = simulation.water?.mesh?.visible ? simulation.water.waterLevel : null;
  simulation.aircraftBreakup?.update(dt, simulation.currentTerrain, waterLevel);
  simulation.crashAftermath?.update(dt, simulation.aircraftBreakup?.pieces,
    simulation.currentTerrain, waterLevel, simulation.aircraftBreakup?.takeContactEvents?.());
  const cues = simulation.crashAftermath?.takeCues?.();
  if (cues?.length) present(cues);
}

export function advancePhysicsFrame(simulation, delta) {
  simulation.physicsAccumulator += clampFrameDelta(delta);
  while (simulation.physicsAccumulator >= simulation.physicsDt) {
    stepPhysics(simulation);
    simulation.physicsAccumulator -= simulation.physicsDt;
    if (simulation.devRunner?.blocksPhysics || simulation.gameFlow?.state === 'debrief' || simulation.demoDirector?.isRestartConfirmOpen) { simulation.physicsAccumulator = 0; break; }
  }
}
