import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareDemoClimbGuidance } from '../src/director/demoClimbGuidance.js';
import { NEON_CLIMB_GUEST } from '../src/director/scenarios/neonClimbGuest.js';
import { createNodeAddonWorker } from './helpers/nodeAddonWorker.js';

const observation = { onGround: true, iasKnots: 5 };
const createWorker = createNodeAddonWorker;

test('a QuickJS guest can propose different targets from lineup telemetry', async () => {
  const source = NEON_CLIMB_GUEST.replace('iasKnots: 175, climbRateMps: 10',
    'iasKnots: 175 + observation.iasKnots, climbRateMps: 8');
  const guidance = prepareDemoClimbGuidance(source, observation, { createWorker });
  await guidance.ready;
  assert.deepEqual(guidance.take(), { iasKnots: 180, climbRateMps: 8 });
  assert.equal(guidance.take(), null);
});

test('the host rejects out-of-range targets and extra command fields', async () => {
  for (const output of ['iasKnots: 250, climbRateMps: 10', 'iasKnots: 175, climbRateMps: 10, throttle: 1']) {
    const source = NEON_CLIMB_GUEST.replace('iasKnots: 175, climbRateMps: 10', output);
    const guidance = prepareDemoClimbGuidance(source, observation, { createWorker });
    await guidance.ready;
    assert.equal(guidance.take(), null);
  }
});

test('leaving lineup cancels an unfinished worker request', async () => {
  let terminated = false;
  const guidance = prepareDemoClimbGuidance(NEON_CLIMB_GUEST, observation, {
    createWorker: () => ({
      postMessage() {},
      terminate() { terminated = true; },
    }),
  });
  assert.equal(guidance.take(), null);
  await guidance.ready;
  assert.equal(terminated, true);
  assert.equal(guidance.take(), null);
});
