/**
 * Reusable timing loop for human-like pilots: discrete scan cadence,
 * reaction latency queue, and immediate re-scan requests.
 *
 * Designed for composition so runway pilots, carrier pilots, and other
 * controllers can share human-timing behavior without inheritance.
 */
export class HumanPilotLoop {
  constructor({ decisionPeriodS = 0.2, reactionDelayS = 0, initialCommand = null } = {}) {
    this.decisionPeriodS = decisionPeriodS;
    this.reactionDelayS = reactionDelayS;
    this.reset({ initialCommand, decisionPeriodS, reactionDelayS });
  }

  reset({
    initialCommand = null,
    decisionPeriodS = this.decisionPeriodS,
    reactionDelayS = this.reactionDelayS,
  } = {}) {
    this.decisionPeriodS = decisionPeriodS;
    this.reactionDelayS = reactionDelayS;
    this.elapsedS = 0;
    this.tick = 0;
    this.nextDecisionS = 0;
    this.commandQueue = [];
    this.activeCommand = initialCommand;
    this.decisionCount = 0;
  }

  /** Request an immediate re-scan on the next step (e.g. on touchdown transition). */
  requestImmediateDecision() {
    this.nextDecisionS = Math.min(this.nextDecisionS, this.elapsedS);
  }

  /**
   * Advance the loop by `dt` seconds. When a decision scan is due, calls
   * `decideFn(tick)` and enqueues the returned command after `reactionDelayS`.
   * Returns the latest command whose reaction delay has elapsed.
   */
  step(dt, decideFn) {
    this.elapsedS += dt;
    this.tick += 1;

    if (this.elapsedS >= this.nextDecisionS) {
      this.nextDecisionS = this.elapsedS + this.decisionPeriodS;
      const cmd = decideFn(this.tick);
      this.decisionCount += 1;
      this.commandQueue.push({
        applyAtS: this.elapsedS + this.reactionDelayS,
        cmd,
      });
    }

    while (this.commandQueue.length > 0 && this.commandQueue[0].applyAtS <= this.elapsedS) {
      this.activeCommand = this.commandQueue.shift().cmd;
    }
    return this.activeCommand;
  }
}
