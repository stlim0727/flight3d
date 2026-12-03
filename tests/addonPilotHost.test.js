import assert from 'node:assert/strict';
import test from 'node:test';
import { createAddonPilotHost } from '../src/pilot/AddonPilotHost.js';
import { createNodeAddonWorker } from './helpers/nodeAddonWorker.js';

const guest = extra => `
export function create(briefing) { return briefing; }
export function step(briefing, tick, observation) {
  return { elevator: observation.pitch, aileron: 0, rudder: 0,
    throttle: briefing.throttle, brakes: tick ? 1 : 0 ${extra} };
}
export function snapshot() { return null; }
export function restore() {}
export function event() { return null; }
export function dispose() {}
`;

test('approved pilot host returns only bounded flight axes', async () => {
  const host = createAddonPilotHost({ createWorker: createNodeAddonWorker });
  await host.start(guest(''), { throttle: 0.5 });
  try {
    const command = await host.tick({ pitch: 0.25 }, { sampleTick: 24 });
    assert.deepEqual(command, { elevator: 0.25, throttle: 0.5, aileron: 0, rudder: 0, brakes: 1 });
    await assert.rejects(host.tick({ pitch: 2 }, { sampleTick: 48 }), { code: 'invalid-command' });
  } finally {
    host.stop();
  }
});

test('the pilot host rejects commands outside the flight control capability', async () => {
  const host = createAddonPilotHost({ createWorker: createNodeAddonWorker });
  await host.start(guest(', gear: false'), { throttle: 0.5 });
  try {
    await assert.rejects(host.tick({ pitch: 0.25 }, { sampleTick: 0 }), { code: 'invalid-command' });
  } finally {
    host.stop();
  }
});
