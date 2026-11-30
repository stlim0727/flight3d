import test from 'node:test';
import assert from 'node:assert/strict';
import { AutopilotControlSession } from '../src/controls/AutopilotControlSession.js';

function controls() {
  const virtual = {};
  return {
    virtual,
    aircraftControlsDisabled: false,
    inputBlocked: false,
    brakes: 0,
    setAircraftControlsDisabled(value) { this.aircraftControlsDisabled = Boolean(value); },
    setVirtualInput(axis, value) { virtual[axis] = value; },
    clearVirtualInputs() { for (const key of Object.keys(virtual)) delete virtual[key]; },
  };
}

test('control session saves flags, drives all axes and restores ownership on release', () => {
  const input = controls();
  let disengaged = 0;
  const session = new AutopilotControlSession(input, { disengage: () => { disengaged += 1; } });
  assert.equal(disengaged, 0);
  session.acquire();
  assert.equal(input.aircraftControlsDisabled, true);
  assert.equal(input.inputBlocked, true);
  assert.equal(disengaged, 1);
  session.apply({ elevator: 0.1, aileron: -0.2, rudder: 0, throttle: 0.8, brakes: 0 });
  assert.deepEqual(input.virtual, { elevator: 0.1, aileron: -0.2, rudder: 0, throttle: 0.8, brakes: 0 });
  assert.equal(session.release(), true);
  assert.equal(input.aircraftControlsDisabled, false);
  assert.equal(input.inputBlocked, false);
  assert.deepEqual(input.virtual, {});
  assert.equal(session.release(), false);
});

test('human acquire keeps input flags unblocked and rejects out-of-range commands', () => {
  const input = controls();
  const session = new AutopilotControlSession(input);
  session.acquire({ human: true });
  assert.throws(() => session.apply({ elevator: 0, aileron: 0, rudder: 0, throttle: -0.1, brakes: 0 }), /invalid-command: throttle/);
  assert.equal(input.inputBlocked, false);
  assert.throws(() => session.apply({ elevator: 2 }), /invalid-command: elevator/);
  assert.throws(() => session.apply({}), /invalid-command/);
});

test('demo acquire disables flight controls without blocking global shortcuts', () => {
  const input = controls();
  const session = new AutopilotControlSession(input);
  session.acquire({ blockInput: false });
  assert.equal(input.aircraftControlsDisabled, true);
  assert.equal(input.inputBlocked, false);
  assert.equal(session.release(), true);
  assert.equal(input.aircraftControlsDisabled, false);
  assert.equal(input.inputBlocked, false);
});
