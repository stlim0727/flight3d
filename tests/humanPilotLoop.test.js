import test from 'node:test';
import assert from 'node:assert/strict';
import { HumanPilotLoop } from '../src/pilot/HumanPilotLoop.js';

test('HumanPilotLoop scans at discrete cadence and delays command application', () => {
  const initial = { elevator: 0 };
  const loop = new HumanPilotLoop({
    decisionPeriodS: 0.2,
    reactionDelayS: 0.1,
    initialCommand: initial,
  });

  // First tick triggers immediate scan, but command waits in delay queue.
  const c1 = loop.step(0.05, tick => ({ elevator: tick * 0.1 }));
  assert.equal(c1, initial);
  assert.equal(loop.decisionCount, 1);
  assert.equal(loop.commandQueue.length, 1);

  // At t = 0.10s, still before applyAtS = 0.15s.
  assert.equal(loop.step(0.05, tick => ({ elevator: tick * 0.1 })), initial);
  assert.equal(loop.decisionCount, 1);

  // At t = 0.15s, first command becomes active.
  const c3 = loop.step(0.05, tick => ({ elevator: tick * 0.1 }));
  assert.deepEqual(c3, { elevator: 0.1 });
  assert.equal(loop.commandQueue.length, 0);
  assert.equal(loop.decisionCount, 1);
});

test('HumanPilotLoop honors requestImmediateDecision and reset', () => {
  const loop = new HumanPilotLoop({
    decisionPeriodS: 0.5,
    reactionDelayS: 0,
    initialCommand: { value: 'init' },
  });

  assert.deepEqual(loop.step(0.01, tick => ({ value: tick })), { value: 1 });
  assert.equal(loop.decisionCount, 1);

  assert.deepEqual(loop.step(0.01, tick => ({ value: tick })), { value: 1 });
  assert.equal(loop.decisionCount, 1);

  loop.requestImmediateDecision();
  assert.deepEqual(loop.step(0.01, tick => ({ value: tick })), { value: 3 });
  assert.equal(loop.decisionCount, 2);

  loop.reset({ initialCommand: { value: 'reset' } });
  assert.equal(loop.elapsedS, 0);
  assert.equal(loop.tick, 0);
  assert.equal(loop.decisionCount, 0);
  assert.equal(loop.commandQueue.length, 0);
  assert.deepEqual(loop.activeCommand, { value: 'reset' });
});
