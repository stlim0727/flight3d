import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { PerspectiveCamera } from 'three';
import { createScenarioAudio } from '../src/addons/scenarioAudio.js';
import { createScenarioSampleLoader } from '../src/addons/scenarioSampleLoader.js';
import { validateScriptCommand } from '../src/addons/scenarioScripts.js';

const sample = {
  id: 'aa-gun-burst',
  url: 'https://pack.example/assets/audio/aa-gun-burst.mp3',
  sha256: createHash('sha256').update('burst').digest('hex'),
};
const at = { x: 20, y: 0, z: 0 };

function fakeAudio() {
  const sources = [];
  const param = () => ({ setTargetAtTime(value) { this.value = value; } });
  const node = () => ({ connect(next) { this.next = next; }, disconnect() { this.disconnected = true; } });
  const ctx = {
    state: 'running', sampleRate: 48000, currentTime: 0,
    createBufferSource() {
      const source = { ...node(), playbackRate: param(), start() { this.started = true; }, stop() { this.stopped = true; } };
      sources.push(source);
      return source;
    },
    createBiquadFilter: () => ({ ...node(), frequency: param() }),
    createGain: () => ({ ...node(), gain: param() }),
    createStereoPanner: () => ({ ...node(), pan: param() }),
    async decodeAudioData() { return { decoded: true }; },
  };
  return { audio: { ctx, masterGain: node(), effectiveVolume: 1 }, sources };
}

test('sample cue validation requires a pinned name and keeps synthesized presets', () => {
  const capabilities = ['audio.playSound'];
  const valid = { preset: 'sample', name: 'aa-gun-burst', position: at, volume: 0.8, pitch: 1 };
  assert.deepEqual(validateScriptCommand({ sounds: [valid] }, capabilities).command.sounds[0], valid);
  for (const name of [undefined, 'https://example.test/a.mp3', '../escape', '']) {
    assert.equal(validateScriptCommand({ sounds: [{ ...valid, name }] }, capabilities).ok, false);
  }
  assert.equal(validateScriptCommand({ sounds: [{ ...valid, preset: 'rumble' }] }, capabilities).ok, true);
});

test('sample loader verifies the digest and decodes each asset once per context', async () => {
  const { audio } = fakeAudio();
  let fetches = 0;
  let decodes = 0;
  const loader = createScenarioSampleLoader({
    fetchImpl: async () => {
      fetches++;
      return { ok: true, body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('burst')); controller.close(); } }) };
    },
  });
  const originalDecode = audio.ctx.decodeAudioData;
  audio.ctx.decodeAudioData = async () => { decodes++; return originalDecode(); };
  const first = await loader.load(audio.ctx, sample);
  const second = await loader.load(audio.ctx, sample);
  assert.equal(first, second);
  assert.equal(fetches, 1);
  assert.equal(decodes, 1);
  await assert.rejects(() => loader.load(audio.ctx, { ...sample, sha256: '0'.repeat(64) }),
    /scenario-sample-checksum-mismatch/);
  loader.clear(audio.ctx);
});

test('sample loader rejects missing, oversized, and redirect responses', async () => {
  const { audio } = fakeAudio();
  const loader = createScenarioSampleLoader({ fetchImpl: async () => ({ ok: false, status: 404 }) });
  await assert.rejects(() => loader.load(audio.ctx, sample), /scenario-sample-fetch-failed: 404/);
  const big = new Uint8Array(2 * 1024 * 1024 + 1);
  const huge = createScenarioSampleLoader({
    fetchImpl: async () => ({ ok: true, body: new ReadableStream({ start(controller) { controller.enqueue(big); controller.close(); } }) }),
  });
  await assert.rejects(() => huge.load(audio.ctx, sample), /scenario-sample-too-large/);
  const redirect = createScenarioSampleLoader({
    fetchImpl: async () => ({ ok: true, redirected: true, body: new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(0)); controller.close(); } }) }),
  });
  await assert.rejects(() => redirect.load(audio.ctx, sample), /scenario-sample-checksum-mismatch/);
});

test('sample cues play decoded buffers through the spatial mixer', async () => {
  const { audio, sources } = fakeAudio();
  const loader = createScenarioSampleLoader({
    fetchImpl: async () => ({ ok: true, body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('burst')); controller.close(); } }) }),
  });
  // play() starts the voice from a `.then` on the load promise. Fetch, stream,
  // crypto.subtle digest (libuv threadpool) and decode take an unbounded number
  // of event-loop turns under load, so await the load the player started. Its
  // `.then` was registered first, so the voice exists once this await resumes.
  const loads = [];
  const trackedLoader = { ...loader, load: (context, asset) => { const task = loader.load(context, asset); loads.push(task); return task; } };
  const player = createScenarioAudio(audio, () => new PerspectiveCamera(), { sampleLoader: trackedLoader });
  player.play('aa', { preset: 'sample', name: sample.id, ...sample, position: at, volume: 0.8, pitch: 1 });
  assert.equal(loads.length, 1, 'play() starts one sample load');
  await loads[0];
  assert.equal(sources.length, 1);
  assert.ok(sources[0].started);
  assert.equal(sources[0].playbackRate.value, 1);
  player.dispose();
});
