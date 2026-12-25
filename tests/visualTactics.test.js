import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseAttack, decide, radioChannel } from '../src/persona/visualTactics.js';
import { Vector3 } from 'three';
import { VisualFighterPilot } from '../src/persona/VisualFighterPilot.js';

test('a transient advantage cannot steal a target, danger preempts pursuit', () => {
  const s = {};
  const a = { key: 1, score: 1 }, b = { key: 2, score: 2 };
  assert.equal(chooseAttack(s, 0, [a], false, 190), 'PRESS');
  assert.equal(chooseAttack(s, 1, [a, b], false, 190), 'PRESS');
  assert.equal(s.target, 1);
  assert.equal(chooseAttack(s, 2, [a, b], false, 190), 'SWITCH');
  assert.equal(s.target, 2);
  assert.equal(chooseAttack(s, 3, [b], true, 190), 'BREAK');
  assert.equal(chooseAttack(s, 4, [b], false, 190), 'BREAK');
  assert.equal(chooseAttack(s, 7, [b], false, 140), 'BREAK');
  assert.equal(chooseAttack(s, 8, [], false, 190), 'SEARCH');
  assert.equal(chooseAttack(s, 9, [a], false, 190), 'REENGAGE');
});

test('only addressed, unexpired warnings cause a blind break, never a target lock', () => {
  const radio = radioChannel();
  radio.send(2, 1, 'WARN', 0);
  radio.send(2, 3, 'WARN', 0);
  const self = { faction: 'hostile', heading: 0, position: { y: 1800 }, iasKnots: 190 };
  const state = {};
  const step = time => decide(state, self, [], [], radio.receive(1, time), time,
    assert.fail, 'visual-engage');
  assert.equal(step(0.4).mode, 'SEARCH');
  assert.deepEqual(radio.receive(4, 2), []);
  assert.equal(step(2).mode, 'BREAK');
  assert.equal(state.target, undefined);
  assert.deepEqual(radio.receive(3, 5), []);
  assert.equal(step(6).mode, 'SEARCH');
});

test('unknown, unseen or unconfirmed allies cannot receive tactical calls or steer formation', () => {
  const profile = { visualTactic: 'thach-weave', stallSpeedKnots: 84,
    perception: { opticalRangeM: 5000, opticalBearingErrorDeg: 3, contactTtlSec: 1.2 },
    reactionSec: { nominal: 0.5, startleMaximum: 1.2 },
    control: { bankLimitDeg: 60 }, guidance: {} };
  const self = { key: 1, faction: 'friendly', canFight: true, iasKnots: 190,
    position: new Vector3(0, 1800, 0), heading: 0, velocity: new Vector3(0, 0, -100) };
  function run(z) {
    const radio = radioChannel();
    const pilot = new VisualFighterPilot(radio, profile, 0, 42, 0, 1800, 100, new Vector3());
    const other = { ...self, key: 2, position: new Vector3(0, 1800, z), alive: true };
    for (let n = 0; n <= 10; n++) pilot.observe(self, [self, other], n / 5, n);
    assert.deepEqual(radio.receive(2, 2), []);
    return [pilot.guidance(self, other, 2), pilot.events];
  }
  assert.deepEqual(run(300), run(3000));
});

test('an unacknowledged request expires and never commits a crossing', () => {
  const state = { partner: 2, seen: 0, plan: { start: 1, side: 1, agreed: false } };
  const self = { key: 1, faction: 'friendly', iasKnots: 195 };
  const result = decide(state, self, [], [], [], 1, assert.fail, 'thach-weave');
  assert.equal(result.mode, 'ABORT');
  assert.equal(state.partner, null);
});
