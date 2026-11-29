import test from 'node:test';
import assert from 'node:assert/strict';
import { DepartureAtc } from '../src/director/DepartureAtc.js';
import { DepartureRadio } from '../src/audio/DepartureRadio.js';

test('delivery clearance and readback precede the apron pushback voice call', () => {
  const calls = [];
  const atc = new DepartureAtc('gate', stage => calls.push(stage));
  assert.match(atc.caption(), /request clearance/);
  assert.deepEqual(calls, []);
  atc.update(100);
  assert.match(atc.caption(), /Squawk 4213/);
  atc.update(100);
  assert.match(atc.caption(), /climb 3000 feet, squawk 4213/);
  atc.update(100);
  assert.match(atc.caption(), /readback correct/);
  atc.update(100);
  assert.deepEqual(calls, ['gate']);
  atc.update(100, true);
  assert.equal(atc.busy, true, 'audio end is required even after reading time');
  atc.update(0, false);
  assert.equal(atc.busy, false);
});

test('caption exchanges work offline and simulation pause preserves the current exchange', () => {
  const atc = new DepartureAtc('departure');
  atc.update(0);
  assert.equal(atc.index, 0);
  while (atc.busy) atc.update(100);
  assert.match(atc.caption(), /climb 3000 feet/);
  assert.equal(atc.busy, false);
});

test('tower handoff completes before the tower holding-short call starts', () => {
  const calls = [];
  const atc = new DepartureAtc('hold', stage => calls.push(stage));
  atc.update(100);
  assert.deepEqual(calls, []);
  atc.update(100);
  assert.deepEqual(calls, ['hold']);
});


test('equipment-clear audio cannot play while the tug is still driving away', () => {
  const calls=[];
  const atc=new DepartureAtc('disconnect', stage=>calls.push(stage));
  atc.update(100,false,false);
  assert.equal(atc.busy,true);
  assert.deepEqual(calls,[]);
  atc.update(0,false,true);
  assert.deepEqual(calls,['disconnect']);
});

function radioFixture() {
  const sources = [];
  const ctx = { currentTime: 0, decodeAudioData: async () => ({ duration: 10 }), createBufferSource() {
    const source = { connect() {}, disconnect() {}, stop() {}, start() {} };
    sources.push(source); return source;
  } };
  const radio = new DepartureRadio({ context: () => ctx, output: () => ({}), muted: () => false,
    fetcher: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(2) }) });
  return { radio, sources };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('lobby cinematic with sound on advances voiced blocks on caption time alone', async () => {
  const { radio } = radioFixture();
  radio.setPaused(true); radio.setSilenced(true); // how the coordinator holds the radio in LOBBY
  const atc = new DepartureAtc('gate', stage => radio.play(stage));
  while (!atc.current?.voice) atc.update(100, radio.busy);
  await settle();
  assert.equal(radio.busy, false);
  const voiced = atc.index;
  atc.update(100, radio.busy);
  assert.notEqual(atc.index, voiced, 'the lobby demo must not wait on a radio it never plays');
});

test('in-flight pause still holds a voiced block until its clip ends', async () => {
  const { radio, sources } = radioFixture();
  const atc = new DepartureAtc('gate', stage => radio.play(stage));
  while (!atc.current?.voice) atc.update(100, radio.busy);
  await settle();
  assert.equal(radio.status, 'playing');
  radio.setPaused(true);
  assert.equal(radio.status, 'paused');
  const voiced = atc.index;
  atc.update(100, radio.busy);
  assert.equal(atc.index, voiced);
  radio.setPaused(false);
  atc.update(100, radio.busy);
  assert.equal(atc.index, voiced, 'resumed clip still plays to its end');
  sources.at(-1).onended();
  atc.update(0, radio.busy);
  assert.notEqual(atc.index, voiced);
});
