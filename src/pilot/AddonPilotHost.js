import { createAddonBehaviorWorker } from '../addons/runtime/addonBehaviorWorker.js';
import { validateCommand } from './PilotProtocol.js';

// Observations include sensor status and uncertainty, so reserve a bounded
// message budget larger than that of a presentation behavior.
const MAX_PILOT_MESSAGE_BYTES = 16 * 1024;

export function createAddonPilotHost({ createWorker } = {}) {
  let behavior;
  let handle;
  return {
    async start(source, briefing) {
      behavior = createAddonBehaviorWorker(source, {
        createWorker,
        maxMessageBytes: MAX_PILOT_MESSAGE_BYTES,
      });
      handle = behavior.create(briefing, briefing.sensorSeed ?? 0);
      await handle.ready;
    },

    async tick(observation, { sampleTick }) {
      const output = await behavior.step(handle, sampleTick, observation);
      const validated = validateCommand(output);
      if (!validated.ok) throw Object.assign(new Error(validated.error), { code: 'invalid-command' });
      if (Object.keys(output).length !== Object.keys(validated.command).length) throw Object.assign(
        new Error('Add-on recovery pilots may only command flight controls'), { code: 'invalid-command' },
      );
      return validated.command;
    },

    stop() {
      if (handle) behavior.dispose(handle);
      handle = null;
    },
  };
}
