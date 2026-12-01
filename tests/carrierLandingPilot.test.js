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
  // Without any glide guidance, the ramp sink target is the only vertical reference.
  const rampObservation = { ...base, navigation: {
    ...base.navigation, rangeToRampM: sensor(40), glideSlopeErrorDeg: { status: 'unavailable' },
  } };
  const unguidedRamp = tuning => {
    const pilot = createPilot();
    pilot.reset(briefing(tuning));
    return pilot.onTick(rampObservation);
  };
  assert.ok(unguidedRamp({ rampSinkFpm: -300 }).elevator < unguidedRamp({}).elevator);
});

test('carrier pilot damps with published attitude-rate sensors', () => {
  const briefing = { decisionPeriodSeconds: 0.2, recommendedSpeeds: { approachKnots: 135 } };
  const elevatorWithPitchRate = pitchRateDegS => {
    const pilot = createPilot();
    pilot.reset(briefing);
    const base = observation();
    return pilot.onTick({ ...base, instruments: { ...base.instruments, pitchRateDegS } }).elevator;
  };
  const still = elevatorWithPitchRate(sensor(0));
  const pitchingUp = elevatorWithPitchRate(sensor(5));
  // Final-approach elevator moves toward its target with a 0.25 s lag.
  const firstTickResponse = 1 - Math.exp(-0.2 / 0.25);
  assert.ok(Math.abs((still - pitchingUp) - 5 * 0.035 * firstTickResponse) < 1e-9, 'sensor pitch rate feeds elevator damping');
});

test('carrier pilot falls back to attitude differences without rate sensors', () => {
  const run = rateSensor => {
    const pilot = createPilot();
    pilot.reset({ decisionPeriodSeconds: 0.2, recommendedSpeeds: { approachKnots: 135 } });
    const at = (pitchDeg, pitchRateDegS) => {
      const base = observation();
      return pilot.onTick({ ...base, instruments: { ...base.instruments, pitchDeg: sensor(pitchDeg), pitchRateDegS } });
    };
    at(2, { status: 'unavailable' });
    return at(3, rateSensor).elevator;
  };
  const fallback = run({ status: 'unavailable' });
  const sensed = run(sensor(5));
  assert.ok(Math.abs(fallback - sensed) < 1e-9, '1 deg over 0.2 s matches a 5 deg/s sensor');
});

const deg = Math.PI / 180;
const approachBriefing = { decisionPeriodSeconds: 0.2, recommendedSpeeds: { approachKnots: 135 } };
// Carrier perception reports the elevation angle above the ramp minus 3.5 deg.
const rampAngleError = (heightM, rangeM) => Math.atan2(heightM, rangeM) / deg - 3.5;
const approachObservation = ({ rangeM, heightM, vsiFpm = -400, iasKnots = 135 }) => {
  const base = observation();
  return {
    ...base,
    instruments: { ...base.instruments, iasKnots: sensor(iasKnots), vsiFpm: sensor(vsiFpm) },
    navigation: { ...base.navigation, rangeToRampM: sensor(rangeM), glideSlopeErrorDeg: sensor(rampAngleError(heightM, rangeM)) },
  };
};

test('carrier glide path ends past the ramp, not at it', () => {
  const elevatorAt = heightM => {
    const pilot = createPilot();
    pilot.reset(approachBriefing);
    return pilot.onTick(approachObservation({ rangeM: 600, heightM })).elevator;
  };
  const onRampLine = elevatorAt(600 * Math.tan(3.5 * deg));
  const onAimPath = elevatorAt((600 + 60) * Math.tan(3.5 * deg));
  assert.ok(onRampLine > onAimPath, 'a path aimed at the ramp is low and commands less sink');
});

test('carrier glide path descends at deck-relative closure, not airspeed', () => {
  // The deck moves away at 25 kt, so closure is well below the 135 kt airspeed.
  const closureMs = (135 - 25) * 0.514444;
  const pathVsiFpm = -Math.tan(3.5 * deg) * closureMs * 196.85;
  const pilot = createPilot();
  pilot.reset(approachBriefing);
  let command;
  for (let tick = 0; tick < 30; tick++) {
    const rangeM = 1500 - tick * 0.2 * closureMs;
    command = pilot.onTick(approachObservation({ rangeM, heightM: (rangeM + 60) * Math.tan(3.5 * deg), vsiFpm: pathVsiFpm }));
  }
  const airspeedPathVsiFpm = -Math.tan(3.5 * deg) * 135 * 0.514444 * 196.85;
  assert.ok((airspeedPathVsiFpm - pathVsiFpm) * 0.00045 < -0.05, 'an airspeed-based target would push the nose down');
  assert.ok(Math.abs(command.elevator) < 0.01, `on path at closure rate, elevator stays neutral (${command.elevator})`);
});

test('carrier ramp sink tuning is only a fallback once glide guidance was received', () => {
  const rampCommand = rampSinkFpm => {
    const pilot = createPilot();
    pilot.reset({ ...approachBriefing, carrierPilot: { rampSinkFpm } });
    pilot.onTick(approachObservation({ rangeM: 200, heightM: 260 * Math.tan(3.5 * deg) }));
    const base = observation();
    return pilot.onTick({ ...base, navigation: {
      ...base.navigation, rangeToRampM: sensor(40), glideSlopeErrorDeg: { status: 'unavailable', reason: 'passed-guidance-limit' },
    } });
  };
  const shallow = rampCommand(-60);
  assert.ok(Number.isFinite(shallow.elevator));
  assert.equal(shallow.elevator, rampCommand(-900).elevator, 'the height estimate carries the path past guidance expiry');
});

test('carrier pilot decodes the ramp-referenced glide angle published by perception', () => {
  const perception = new PilotPerception({ sensorSeed: 1, noise: false, physicsHz: 120, mission: 'carrier-landing-v1', runway: { headingDeg: 270, elevationM: 16.5 } });
  const heightM = 30, rangeM = 400;
  const obs = perception.sample({
    iasKnots: 135, groundSpeedKnots: 130, pitchDeg: 2, rollDeg: 0, headingDeg: 270,
    altitudeFt: (16.5 + heightM) * 3.28084, radioAltFt: 300, vsiFpm: -400, rangeToRampM: rangeM,
    arrestorZoneRemainingM: rangeM, weightOnWheels: false,
  }, 0);
  const decoded = Math.tan((obs.navigation.glideSlopeErrorDeg.mean + 3.5) * deg) * rangeM;
  assert.ok(Math.abs(decoded - heightM) < 0.01, `pilot decoding matches perception (${decoded})`);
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

  // Glide-path sink targets reach about -840 fpm, so saturate with a larger sink error.
  const atRamp = pilot.onTick({
    ...highSink,
    instruments: { ...base.instruments, vsiFpm: sensor(-4000) },
    navigation: { ...base.navigation, rangeToRampM: sensor(40) },
  });
  assert.equal(atRamp.elevator, 0.55);
});
