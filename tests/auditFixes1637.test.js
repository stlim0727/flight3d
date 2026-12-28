import test from 'node:test';
import assert from 'node:assert/strict';

import { waterMaskFormat, sampleWaterMask } from '../src/environment/openWorldWaterMaskData.js';
import { sampleEntityPose } from '../src/replay/EntityReplayPlayback.js';
import { RoomSession } from '../src/multiplayer/RoomSession.js';
import { PROTOCOL_VERSION, SESSION_CONTRACT } from '../src/multiplayer/compatibility.js';
import { DEFAULT_CONFIG } from '../src/multiplayer/protocol.js';
import { resetFlightSessionState } from '../src/core/flightSessionState.js';
import { FlightAudio } from '../src/audio/FlightAudio.js';

test('waterMaskFormat honors explicit alphaOnly flag after structuredClone strips expando', () => {
  const size = 512;
  const mask = new Uint8Array(size * size);
  mask[0] = 255;
  assert.equal(mask.alphaOnly, undefined);

  const fmt = waterMaskFormat(mask, true);
  assert.deepEqual(fmt, { size: 512, stride: 1, offset: 0 });
  assert.equal(sampleWaterMask(mask, 0, 0), false, 'without alphaOnly expando, raw array falls back to RGBA');
});

test('sampleEntityPose extrapolates moving vessel velocity after 2+ samples', () => {
  const entity = {
    kind: 'vessel',
    velocity: { x: 10, z: -5 },
    samples: [
      [0, 0, 0, 0, 90, 0, 0],
      [2, 20, 0, -10, 90, 0, 0],
    ],
  };

  const pose = sampleEntityPose(entity, 5);
  assert.equal(pose.x, 50);
  assert.equal(pose.z, -25);
  assert.equal(pose.headingDeg, 90);
});

test('sampleEntityPose keeps non-vessel entities stationary after final sample', () => {
  const entity = {
    kind: 'prop',
    velocity: { x: 10, z: -5 },
    samples: [
      [0, 0, 0, 0, 0, 0, 0],
      [2, 20, 0, -10, 0, 0, 0],
    ],
  };

  const pose = sampleEntityPose(entity, 5);
  assert.equal(pose.x, 20);
  assert.equal(pose.z, -10);
});

test('RoomSession preserves contract.worldHash and rejects mismatched peer worldHash', () => {
  const sent = [];
  const hostHash = 'a'.repeat(64);
  const guestHash = 'b'.repeat(64);
  const session = new RoomSession({
    host: true,
    name: 'Host',
    config: { ...DEFAULT_CONFIG },
    contract: { flight: SESSION_CONTRACT.flight, worldHash: hostHash },
    send: msg => sent.push(msg),
  });

  assert.equal(session.contract.worldHash, hostHash);
  session.receive({
    type: 'hello',
    version: PROTOCOL_VERSION,
    contract: { flight: SESSION_CONTRACT.flight, worldHash: guestHash },
    name: 'Guest',
  });
  assert.equal(session.state, 'ended');
  assert.equal(sent.at(-1)?.type, 'reject');
});

test('resetFlightSessionState resets rocketPodSystem when resetCombat is true', () => {
  let rocketResets = 0;
  const sim = {
    missileCombat: { reset() {}, loaded: 6 },
    missileCombatView: { clear() {} },
    cannonCombatView: { clear() {} },
    rocketPodSystem: { reset() { rocketResets += 1; } },
    rearmSystem: { reset() {} },
  };

  resetFlightSessionState(sim, { resetCombat: false, resetAudio: false });
  assert.equal(rocketResets, 0);

  resetFlightSessionState(sim, { resetCombat: true, resetAudio: false });
  assert.equal(rocketResets, 1);
});

test('FlightAudio.silenceOnCrash silences helicopter synthesizer', () => {
  let silenceArgs = null;
  const fake = {
    crashed: false,
    ctx: { currentTime: 4.5 },
    departureRadio: { stop() {} },
    bangkokRadio: null,
    remoteEngines: null,
    combat: null,
    impacts: { silence() {} },
    helicopter: { silence(t, tc) { silenceArgs = [t, tc]; } },
    cancelSpeech() {},
  };

  FlightAudio.prototype.silenceOnCrash.call(fake);
  assert.equal(fake.crashed, true);
  assert.deepEqual(silenceArgs, [4.5, 0.02]);
});
