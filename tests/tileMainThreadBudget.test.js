import assert from 'node:assert/strict';
import test from 'node:test';
import { createTileMainThreadBudget } from '../src/environment/tileMainThreadBudget.js';

test('createTileMainThreadBudget shares a single budget across multiple layers', () => {
  let time = 100;
  const budget = createTileMainThreadBudget({
    budgetMs: 4,
    now: () => time,
    schedule: () => {},
  });

  // Layer A spends 2 ms -> still under 4 ms budget
  assert.equal(budget.shouldYield(2), false);
  // Layer B spends 1.5 ms -> 3.5 ms total, still under 4 ms
  assert.equal(budget.shouldYield(1.5), false);
  // Layer C spends 1 ms -> 4.5 ms total, budget exhausted -> yield!
  assert.equal(budget.shouldYield(1), true);

  // Next frame window (>= 8 ms later) resets budget automatically
  time += 16;
  assert.equal(budget.shouldYield(1), false);
});

test('createTileMainThreadBudget wakes waiters in FIFO order across turns', async () => {
  const scheduled = [];
  let time = 0;
  const budget = createTileMainThreadBudget({
    budgetMs: 3,
    now: () => time,
    schedule: fn => scheduled.push(fn),
  });

  const order = [];
  const p1 = budget.yieldTurn().then(() => { order.push(1); budget.shouldYield(4); });
  const p2 = budget.yieldTurn().then(() => { order.push(2); });

  assert.equal(scheduled.length, 1);
  // First flush wakes waiter 1; waiter 1 immediately spends 4 ms (>= 3 ms budget).
  // Waiter 2 must wait until next flush.
  scheduled.shift()();
  await p1;
  assert.deepEqual(order, [1]);

  scheduled.shift()?.();
  await p2;
  assert.deepEqual(order, [1, 2]);
});

test('createTileMainThreadBudget resolves immediately on abort', async () => {
  const scheduled = [];
  const budget = createTileMainThreadBudget({
    budgetMs: 3,
    schedule: fn => scheduled.push(fn),
  });
  const controller = new AbortController();
  const p = budget.yieldTurn(controller.signal);
  controller.abort();
  await p;
  assert.equal(budget.stats().waiters, 1);
  scheduled.shift()?.();
  assert.equal(budget.stats().waiters, 0);
});
