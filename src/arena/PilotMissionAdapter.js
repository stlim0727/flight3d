import { SimulatorMissionAdapter } from './SimulatorMissionAdapter.js';
import { SlalomMissionAdapter } from './SlalomMissionAdapter.js';
import { CarrierLandingAdapter } from './CarrierLandingAdapter.js';

/** Choose a bridge before preparation; all execution still has one owner. */
export class PilotMissionAdapter {
  constructor(sim) { this.sim = sim; this.current = null; }
  async prepare(options) {
    if (typeof this.sim.clearCrashState === 'function') {
      this.sim.clearCrashState();
    } else {
      this.sim.isCrashed = false;
      this.sim.crashResult = null;
    }
    this.current?.release();
    // Every runner start, including a results-screen retry, owns a fresh recording.
    // Replay uses SlalomMissionAdapter directly and does not enter this path.
    this.sim.beginFlightRecording?.();
    const isValley = options.missionId === 'valley-slalom-v1' || options.missionId === 'valley-low-v1' || options.missionId === 'valley';
    const isCarrier = options.missionId === 'carrier-landing-v1';
    this.current = isCarrier
      ? new CarrierLandingAdapter(this.sim)
      : isValley ? new SlalomMissionAdapter(this.sim) : new SimulatorMissionAdapter(this.sim);
    return this.current.prepare(options);
  }
  acquire(options) { return this.current.acquire(options); }
  apply(command) { return this.current.apply(command); }
  step() { return this.current.step(); }
  snapshot(tick) { return this.current.snapshot(tick); }
  pose() { return this.current.pose(); }
  release() { return this.current?.release(); }
  observe(perception, snapshot, tick, evaluator) {
    return this.current.observe?.(perception, snapshot, tick, evaluator) ?? perception.sample(snapshot, tick);
  }
}
