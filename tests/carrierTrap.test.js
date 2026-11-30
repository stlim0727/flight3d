import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CARRIER_TRAP_LIMITS, createCarrierTrapState, effectiveCarrierTrapLimits, updateCarrierTrap,
} from '../src/arena/carrierTrap.js';

const limits = CARRIER_TRAP_LIMITS;
const base = (overrides = {}) => ({
  tick: 1, vesselId: 'cv6', onDeck: true, inArrestorZone: true, localX: 0, localZ: 70,
  deckRelativeSpeedMps: 60, sinkRateMps: 2, headingDeg: 270, deckHeadingDeg: 270,
  rollDeg: 0, grounded: false, crashed: false, damaged: false, bodyContact: false,
  forwardProgressM: 0, ...overrides,
});

function run(snapshots, effective = limits) {
  const state = createCarrierTrapState(0);
  let result = {};
  snapshots.forEach((snapshot, index) => {
    result = updateCarrierTrap(state, { ...snapshot, tick: index + 1 }, effective, result) ?? result;
  });
  return { state, result };
}

test('carrier trap limits have one effective source with overrides', () => {
  const effective = effectiveCarrierTrapLimits({ carrierTrap: { maximumSinkRateMps: 5, stopTicks: 12 } });
  assert.equal(effective.maximumSinkRateMps, 5);
  assert.equal(effective.stopTicks, 12);
  assert.equal(effective.rulesVersion, limits.rulesVersion);
});

test('valid trap starts on first main contact and stops on moving deck', () => {
  const contact = base({ grounded: true });
  const after = Array.from({ length: limits.stopTicks + 1 }, (_, i) => base({
    tick: i + 2, grounded: true, deckRelativeSpeedMps: 1,
    inArrestorZone: true, forwardProgressM: i * 0.1,
  }));
  const { state, result } = run([base(), contact, ...after]);
  assert.equal(state.phase, 'stopped');
  assert.equal(result.status, 'succeeded');
  assert.equal(result.reason, 'trapped');
  assert.equal(state.touchdown.sinkRateMps, 2);
  assert.ok(state.wireTick !== null);
});

test('touchdown outside arrestor zone fails', () => {
  const { state } = run([base(), base({ grounded: true, inArrestorZone: false })]);
  assert.equal(state.phase, 'failed');
});

test('hard touchdown fails', () => {
  const { state } = run([base(), base({ grounded: true, sinkRateMps: limits.maximumSinkRateMps + 1 })]);
  assert.equal(state.phase, 'failed');
});

test('bolter fails after leaving arrestor zone beyond allowance', () => {
  const shots = [
    base(), base({ grounded: true }),
    base({ tick: 3, grounded: true, inArrestorZone: false, forwardProgressM: limits.maximumBolterDistanceM + 1 }),
  ];
  const { state } = run(shots);
  assert.equal(state.phase, 'failed');
});

test('post-wire stop confirmation uses deck-relative speed, not gear compression', () => {
  const shots = [base(), base({ grounded: true })];
  for (let i = 0; i < limits.stopTicks + 1; i++) {
    shots.push(base({ tick: i + 3, grounded: i % 2 === 0, deckRelativeSpeedMps: 1 }));
  }
  const { state, result } = run(shots);
  assert.equal(state.phase, 'stopped');
  assert.equal(result.status, 'succeeded');
  assert.equal(result.reason, 'trapped');
});

test('off-deck approach snapshots are ignored until deck contact', () => {
  const shots = [
    base({ tick: 1, onDeck: false, vesselId: null, localX: NaN, localZ: NaN, deckRelativeSpeedMps: NaN, deckHeadingDeg: NaN }),
    base({ tick: 2, grounded: true }),
  ];
  const { state } = run(shots);
  assert.notEqual(state.phase, 'failed');
  assert.equal(state.phase, 'touchdown');
});

test('wrong sampled vessel fails after touchdown', () => {
  const shots = [base(), base({ grounded: true }), base({ tick: 3, grounded: true, vesselId: 'other-cv' })];
  const { state } = run(shots);
  assert.equal(state.phase, 'failed');
});

test('forward rollout beyond allowance fails', () => {
  const shots = [
    base(), base({ grounded: true, localZ: 80 }),
    base({ tick: 3, grounded: true, inArrestorZone: false, localZ: 60, forwardProgressM: limits.maximumBolterDistanceM + 1 }),
  ];
  const { state } = run(shots);
  assert.equal(state.phase, 'failed');
});

test('invalid finite metrics fail the trap', () => {
  const shots = [base(), base({ grounded: true, sinkRateMps: NaN })];
  const { state } = run(shots);
  assert.equal(state.phase, 'failed');
});

test('hard bounce recontact fails', () => {
  const shots = [
    base(), base({ grounded: true }), base({ tick: 3, grounded: false }),
    base({ tick: 4, grounded: true, sinkRateMps: 12 }),
  ];
  const { state } = run(shots);
  assert.equal(state.phase, 'failed');
});

test('water or body impact fails', () => {
  const { state } = run([base({ bodyContact: true })]);
  assert.equal(state.phase, 'failed');
});
