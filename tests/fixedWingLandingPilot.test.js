import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIXED_WING_PILOT_PROFILES,
  FixedWingLandingPilot,
  LANDING_PHASES,
  resolveFixedWingPilotProfile,
} from '../src/pilot/FixedWingLandingPilot.js';

function createMockSim(aircraftId = 'B738', { mass = 66000, noseDown = false, mainsDown = false } = {}) {
  return {
    currentAircraftId: aircraftId,
    position: { x: 0, y: 120, z: 0 },
    linearVelocity: { x: 0, y: -3.5, z: -72 },
    aero: { beta: 0, mass },
    gear: {
      cgGroundHeightM: 3.5,
      contacts: [
        { isGrounded: noseDown },
        { isGrounded: mainsDown },
        { isGrounded: mainsDown },
      ],
    },
    telemetry: {
      iasKnots: 142,
      pitchDeg: 2.0,
      rollDeg: 0.5,
      headingDeg: 180,
      onGround: mainsDown,
    },
  };
}

test('resolveFixedWingPilotProfile returns frozen declarative profiles and defaults to B738', () => {
  for (const id of ['C172', 'F16', 'B738']) {
    const profile = resolveFixedWingPilotProfile(id);
    assert.equal(profile, FIXED_WING_PILOT_PROFILES[id]);
    assert.equal(Object.isFrozen(profile), true);
    assert.ok(Number.isFinite(profile.decisionPeriodS) && profile.decisionPeriodS > 0);
    assert.ok(Number.isFinite(profile.reactionDelayS) && profile.reactionDelayS >= 0);
  }
  assert.equal(resolveFixedWingPilotProfile('UNKNOWN_AIRCRAFT'), FIXED_WING_PILOT_PROFILES.B738);
});

test('FixedWingLandingPilot scans at discrete cadence, delays commands, and honors immediate re-scan', () => {
  const profile = resolveFixedWingPilotProfile('B738');
  const runway = { headingDeg: 180, elevationM: 10, gsAngleDeg: 3.0, aimPointM: 300 };
  const pilot = new FixedWingLandingPilot({ profile, runway, physicsHz: 120 });
  const sim = createMockSim('B738');

  pilot.step(sim, LANDING_PHASES.INTERCEPT, -3500, 120, 1 / 120);
  assert.equal(pilot.pilotDecisionCount, 1);
  assert.equal(pilot.commandQueue.length, 1);

  for (let i = 0; i < 6; i += 1) {
    pilot.step(sim, LANDING_PHASES.INTERCEPT, -3450, 110, 1 / 120);
  }
  assert.equal(pilot.pilotDecisionCount, 1, 'holds previous decision between human scans');

  pilot.requestImmediateDecision();
  pilot.step(sim, LANDING_PHASES.ROLLOUT, 450, 4, 1 / 120);
  assert.equal(pilot.pilotDecisionCount, 2, 're-scans immediately when requested on touchdown');
});

test('FixedWingLandingPilot accepts arbitrary runway geometry and produces bounded rollout commands', () => {
  const runway = { headingDeg: 270, elevationM: 120, gsAngleDeg: 3.5, aimPointM: 280 };
  const sim = createMockSim('C172', { mass: 1050, noseDown: true, mainsDown: true });
  sim.position.y = 123.5;
  sim.linearVelocity = { x: -20, y: 0, z: 0 };
  sim.telemetry = { iasKnots: 45, pitchDeg: 0, rollDeg: 0, headingDeg: 270, onGround: true };

  const pilot = new FixedWingLandingPilot({
    profile: resolveFixedWingPilotProfile('C172'),
    runway,
    physicsHz: 120,
  });

  let cmd = null;
  for (let i = 0; i < 30; i += 1) {
    cmd = pilot.step(sim, LANDING_PHASES.ROLLOUT, 200, 0, 1 / 120);
  }
  assert.ok(cmd.aileron <= 0, 'C172 profile holds into-wind aileron bias during rollout');
  assert.equal(cmd.spoilers, 1.0);
  assert.equal(cmd.brakes, 0.25, 'C172 uses light high-speed balanced braking above split speed');
});
