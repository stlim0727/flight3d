import { SimulatorMissionAdapter } from './SimulatorMissionAdapter.js';
import { SlalomMissionAdapter } from './SlalomMissionAdapter.js';
import { createCarrierRecoveryAdapter } from './CarrierRecoveryAdapter.js';
import { MISSION_ADAPTER_CORE_API } from './missionAdapterApi.js';
import { clearFlightCrashState } from '../core/flightSessionState.js';

const ADAPTER_METHODS = ['prepare', 'acquire', 'apply', 'step', 'snapshot', 'pose', 'release'];

function assertMissionAdapter(adapter) {
  if (!adapter || ADAPTER_METHODS.some(method => typeof adapter[method] !== 'function')) {
    throw new TypeError('invalid mission adapter');
  }
  return adapter;
}

/** Choose a bridge before preparation; all execution still has one owner.
 * Registered adapters are opt-in per missionId; built-ins remain the default.
 */
export class PilotMissionAdapter {
  constructor(sim, { missionAdapters = new Map(), coreApi = MISSION_ADAPTER_CORE_API } = {}) {
    this.sim = sim;
    this.current = null;
    this.rankedMode = false;
    this.missionAdapters = new Map(missionAdapters);
    this.coreApi = coreApi;
  }

  registerMissionAdapter(missionId, factory) {
    if (!missionId || typeof missionId !== 'string' || typeof factory !== 'function') {
      throw new TypeError('invalid mission adapter registration');
    }
    this.missionAdapters.set(missionId, factory);
  }
  async prepare(options) {
    if (typeof this.sim.clearCrashState === 'function') {
      this.sim.clearCrashState();
    } else {
      clearFlightCrashState(this.sim);
    }
    this.current?.release();
    const isValley = options.missionId === 'valley-slalom-v1' || options.missionId === 'valley-low-v1' || options.missionId === 'valley';
    const factory = options.scenarioDescriptor?.recovery === options.missionId
      ? createCarrierRecoveryAdapter : this.missionAdapters.get(options.missionId);
    // Built-in missions submit scores. End the add-on scenario before their
    // preparation can change scenery or advance the flight.
    this.rankedMode = !factory && (isValley || options.missionId === 'takeoff-basic-v1'
      || options.missionId === 'landing-basic-v1');
    if (this.rankedMode && this.sim.addonScenarioRunner?.scenario) this.sim.stopAddonScenario?.();
    // Every runner start, including a results-screen retry, owns a fresh recording.
    // Replay uses SlalomMissionAdapter directly and does not enter this path.
    this.sim.beginFlightRecording?.();
    this.current = factory
      ? assertMissionAdapter(factory({ sim: this.sim, options, core: this.coreApi }))
      : isValley
        ? new SlalomMissionAdapter(this.sim) : new SimulatorMissionAdapter(this.sim);
    return this.current.prepare(options);
  }
  acquire(options) { return this.current.acquire(options); }
  apply(command) { return this.current.apply(command); }
  step() { return this.current.step(); }
  snapshot(tick) { return this.current.snapshot(tick); }
  createEvaluator(manifest) { return this.current?.createEvaluator?.(manifest); }
  restoreBehavior(checkpoint) { return this.current?.restoreBehavior?.(checkpoint); }
  stepBehavior(tick, observation) { return this.current?.stepBehavior?.(tick, observation); }
  stepBehaviorTransition(tick) { return this.current?.stepBehaviorTransition?.(tick); }
  stepEffects(tick, snapshot) { return this.current?.stepEffects?.(tick, snapshot); }
  stepEffectsTransition(tick, phase) { return this.current?.stepEffectsTransition?.(tick, phase); }
  restoreEffects(checkpoint) { return this.current?.restoreEffects?.(checkpoint); }
  updateEffects(elapsed) { return this.current?.updateEffects?.(elapsed); }
  pose() { return this.current.pose(); }
  release(reason = null) {
    try { return this.current?.release(reason); }
    finally { this.rankedMode = false; }
  }
  observe(perception, snapshot, tick, evaluator) {
    return this.current.observe?.(perception, snapshot, tick, evaluator) ?? perception.sample(snapshot, tick);
  }
}
