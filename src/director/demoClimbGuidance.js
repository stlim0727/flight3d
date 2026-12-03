import { createAddonBehaviorWorker } from '../addons/runtime/addonBehaviorWorker.js';

const DESCRIPTOR = {
  kind: 'demo-climb-targets',
  abiVersion: 1,
  capabilities: ['flight.lineup.read', 'flight.climb-targets.propose'],
};

function validTargets(command) {
  return command && Object.keys(command).length === 2
    && Number.isFinite(command.iasKnots) && command.iasKnots >= 150 && command.iasKnots <= 200
    && Number.isFinite(command.climbRateMps) && command.climbRateMps >= 5 && command.climbRateMps <= 15;
}

/** Ask once during lineup. Read the accepted targets synchronously at takeoff. */
export function prepareDemoClimbGuidance(source, { onGround, iasKnots }, { createWorker } = {}) {
  const behavior = createAddonBehaviorWorker(source, { createWorker });
  let handle;
  let targets = null;
  let cancelled = false;
  const close = () => {
    if (!handle) return;
    behavior.dispose(handle);
    handle = null;
  };
  const ready = (async () => {
    try {
      handle = behavior.create(DESCRIPTOR, 0);
      const command = await behavior.step(handle, 0, { onGround, iasKnots });
      if (!cancelled && validTargets(command)) {
        targets = { iasKnots: command.iasKnots, climbRateMps: command.climbRateMps };
      }
    } catch {
      // The host can fly using its baseline targets.
    } finally {
      close();
    }
  })();

  function cancel() {
    cancelled = true;
    targets = null;
    close();
  }

  return {
    ready,
    take() {
      const accepted = targets;
      cancel();
      return accepted;
    },
    cancel,
  };
}
