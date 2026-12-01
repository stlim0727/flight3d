import test from 'node:test';
import assert from 'node:assert/strict';
import { createPilot, carrierLandingPilotSource } from '../src/pilot/examples/carrierLanding.js';
import { PilotPerception } from '../src/pilot/PilotPerception.js';
import { createBriefing } from '../src/pilot/PilotProtocol.js';

const sensor = mean => ({ status: 'available', mean, std: 0 });
const observation = (overrides = {}) => ({
  instruments: Object.fromEntries(Object.entries({
    iasKnots: 135, groundSpeedKnots: 130, pitchDeg: 2, rollDeg: 0, headingDeg: 270,
    altitudeFt: 300, radioAltFt: 300, vsiFpm: -400, tasKnots: 140,
    pitchRateDegS: 0, rollRateDegS: 0, yawRateDegS: 0,
  }).map(([key, value]) => [key, sensor(value)])),
  navigation: {
    centerlineOffsetM: sensor(0), headingErrorDeg: sensor(0),
    rangeToRampM: sensor(900), arrestorZoneRemainingM: sensor(900), glideSlopeErrorDeg: sensor(0),
  },
  feedback: { weightOnWheels: { status: 'available', value: false } },
  pilot: { gZ: 1, consciousness: 1, responsiveness: 1, isGLOC: false },
  ...overrides,
});

test('carrier pilot source is self-contained', async () => {
  assert.ok(carrierLandingPilotSource.includes('export function createPilot'));
  const module = await import('data:text/javascript;base64,' + Buffer.from(carrierLandingPilotSource).toString('base64'));
  assert.equal(typeof module.createPilot, 'function');
});

test('carrier pilot emits bounded commands in groove and rollout', () => {
  const pilot = createPilot();
  pilot.reset({ decisionPeriodSeconds: 0.2, recommendedSpeeds: { approachKnots: 135 } });
  for (let i = 0; i < 30; i++) {
    const cmd = pilot.onTick(observation({ navigation: {
      centerlineOffsetM: sensor(Math.sin(i / 4) * 4), headingErrorDeg: sensor(Math.cos(i / 5) * 2),
      rangeToRampM: sensor(900 - i * 5), arrestorZoneRemainingM: sensor(800), glideSlopeErrorDeg: sensor(Math.sin(i / 6)),
    } }));
    for (const [key, value] of Object.entries(cmd)) {
      assert.ok(Number.isFinite(value));
      assert.ok(value >= (['throttle', 'brakes'].includes(key) ? 0 : -1));
      assert.ok(value <= 1);
    }
  }
  const rollout = pilot.onTick(observation({ feedback: { weightOnWheels: { status: 'available', value: true } } }));
  assert.equal(rollout.throttle, 0);
  assert.ok(rollout.brakes > 0);
});

test('carrier perception exposes noisy approach fields and guidance expiry', () => {
  const perception = new PilotPerception({ sensorSeed: 7, noise: true, physicsHz: 120, mission: 'carrier-landing-v1', runway: { headingDeg: 270, elevationM: 16.5 } });
  const snapshot = {
    iasKnots: 135, groundSpeedKnots: 130, pitchDeg: 2, rollDeg: 0, headingDeg: 270,
    altitudeFt: 300, radioAltFt: 300, vsiFpm: -400, rangeToRampM: 900,
    arrestorZoneRemainingM: 700, weightOnWheels: false,
  };
  const obs = perception.sample(snapshot, 0);
  assert.equal(obs.navigation.rangeToRampM.status, 'available');
  assert.equal(obs.navigation.arrestorZoneRemainingM.status, 'available');
  assert.equal(obs.navigation.glideSlopeErrorDeg.status, 'available');
  const expired = perception.sample({ ...snapshot, rangeToRampM: 40 }, 24);
  assert.equal(expired.navigation.glideSlopeErrorDeg.status, 'unavailable');
});


test('carrier pilot tuning comes from briefing profile', () => {
  const pilot = createPilot();
  pilot.reset(createBriefing({
    id: 'carrier-profile-v1',
    type: 'carrier-landing',
    carrierPilot: { rampRangeM: 50, maxBankDeg: 3, rolloutBrake: 0.4 },
    recommendedSpeeds: { approachKnots: 150 },
  }));
  const base = observation();
  const beforeRamp = pilot.onTick({ ...base, navigation: { ...base.navigation, rangeToRampM: sensor(200) } });
  const atRampCommand = pilot.onTick({ ...base, navigation: { ...base.navigation, rangeToRampM: sensor(40), glideSlopeErrorDeg: { status: 'unavailable' } } });
  assert.ok(atRampCommand.elevator !== beforeRamp.elevator);
  const rollout = pilot.onTick({
    ...base,
    navigation: { ...base.navigation, rangeToRampM: sensor(40), glideSlopeErrorDeg: { status: 'unavailable' } },
    feedback: { weightOnWheels: { status: 'available', value: true } },
  });
  assert.equal(rollout.brakes, 0.4);
});

test('arena carrier pilot source applies throttle and ramp-sink tuning', () => {
  assert.ok(carrierLandingPilotSource.includes('config.throttleBase'));
  assert.ok(carrierLandingPilotSource.includes('config.rampSinkFpm'));
  const briefing = carrierPilot => createBriefing({
    id: 'carrier-tuning-v1', type: 'carrier-landing', carrierPilot,
    recommendedSpeeds: { approachKnots: 135 },
  });
  const tunedPilot = createPilot();
  tunedPilot.reset(briefing({ throttleBase: 0.25, rampSinkFpm: -300 }));
  const base = observation();
  const groove = tunedPilot.onTick({ ...base, navigation: { ...base.navigation, rangeToRampM: sensor(200) } });
  assert.ok(Math.abs(groove.throttle - 0.25) < 1e-9);
  const rampObservation = { ...base, navigation: {
    ...base.navigation, rangeToRampM: sensor(40), glideSlopeErrorDeg: { status: 'unavailable' },
  } };
  const tunedRamp = tunedPilot.onTick(rampObservation);
  const defaultPilot = createPilot();
  defaultPilot.reset(briefing({}));
  defaultPilot.onTick({ ...base, navigation: { ...base.navigation, rangeToRampM: sensor(200) } });
  const defaultRamp = defaultPilot.onTick(rampObservation);
  assert.ok(tunedRamp.elevator < defaultRamp.elevator);
});

test('carrier pilot smooths final approach corrections and responds immediately at the ramp', () => {
  const pilot = createPilot();
  const base = observation();
  const steady = pilot.onTick(base).elevator;
  const highSink = { ...base, instruments: { ...base.instruments, vsiFpm: sensor(-2000) } };

  const firstCorrection = pilot.onTick(highSink).elevator;
  const secondCorrection = pilot.onTick(highSink).elevator;
  assert.ok(firstCorrection > steady && firstCorrection < secondCorrection);
  assert.ok(secondCorrection < 0.55);

  const atRamp = pilot.onTick({
    ...highSink,
    navigation: { ...base.navigation, rangeToRampM: sensor(40) },
  });
  assert.equal(atRamp.elevator, 0.55);
});
