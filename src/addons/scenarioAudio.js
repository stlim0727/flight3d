import { Quaternion, Vector3 } from 'three';
import { exteriorAirCutoff, exteriorDistanceGain, stereoPan } from '../audio/distanceAcoustics.js';

const MAX_VOICES = 8;
const VOICES_PER_SECOND = 12;
const MAX_DISTANCE = 2400;
const MAX_GAIN = 0.18;
const PRESETS = {
  chime: { duration: 0.55, frequency: 660, noiseMix: 0 },
  hiss: { duration: 0.7, frequency: 260, noiseMix: 1 },
  rumble: { duration: 1.1, frequency: 54, noiseMix: 0.4 },
  siren: { duration: 2.6, frequency: 440, noiseMix: 0 },
};

function synthesize(context, preset) {
  const { duration, frequency, noiseMix } = PRESETS[preset];
  const rate = 16_000;
  const buffer = context.createBuffer(1, Math.ceil(rate * duration), rate);
  const data = buffer.getChannelData(0);
  let seed = 42;
  let noise = 0;
  let phase = 0;
  for (let index = 0; index < data.length; index++) {
    const time = index / rate;
    if (preset === 'siren') {
      const cycle = time / duration;
      const hz = cycle < 0.48
        ? 380 + (760 - 380) * (cycle / 0.48)
        : 760 - (760 - 410) * ((cycle - 0.48) / 0.52);
      phase += (2 * Math.PI * hz) / rate;
      const horn = 0.65 * Math.sin(phase) + 0.25 * Math.sin(phase * 2) + 0.1 * Math.sin(phase * 3);
      const env = Math.min(1, time / 0.06) * Math.min(1, (duration - time) / 0.12);
      data[index] = env * horn;
      continue;
    }
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    noise += (preset === 'rumble' ? 0.035 : 0.3) * (seed / 0x80000000 - 1 - noise);
    const tone = Math.sin(2 * Math.PI * frequency * time);
    const envelope = Math.min(1, time / 0.025) * (1 - time / duration) ** 2;
    data[index] = envelope * (tone * (1 - noiseMix) + noise * noiseMix);
  }
  return buffer;
}

export function createScenarioAudio(audio, getCamera, { sampleLoader = null } = {}) {
  const voices = new Set();
  const buffers = new Map();
  const listener = new Vector3();
  const right = new Vector3();
  const orientation = new Quaternion();
  let tokens = MAX_VOICES;
  let bufferContext;

  function sampleCamera() {
    const camera = getCamera();
    if (!camera) return false;
    camera.getWorldPosition(listener);
    camera.getWorldQuaternion(orientation);
    right.set(1, 0, 0).applyQuaternion(orientation);
    return true;
  }

  function mix(voice, now) {
    const distance = listener.distanceTo(voice.position);
    const maxDistance = voice.preset === 'siren' ? 4000 : MAX_DISTANCE;
    voice.gain.gain.setTargetAtTime(
      distance < maxDistance ? voice.volume * MAX_GAIN * exteriorDistanceGain(distance) : 0, now, 0.02);
    voice.filter.frequency.setTargetAtTime(exteriorAirCutoff(distance), now, 0.02);
    voice.pan?.pan.setTargetAtTime(stereoPan(voice.position, listener, right), now, 0.02);
  }

  function release(voice, stop) {
    if (!voices.delete(voice)) return;
    voice.source.onended = null;
    if (stop) voice.source.stop();
    for (const node of [voice.source, voice.filter, voice.gain, voice.pan]) node?.disconnect();
  }

  function outputReady() {
    return audio?.ctx?.state === 'running' && audio.masterGain
      && !audio.isPaused && !audio.isReplayPaused && audio.effectiveVolume > 0;
  }

  function startVoice(owner, spec, buffer) {
    const maxDistance = spec.preset === 'siren' ? 4000 : MAX_DISTANCE;
    if (tokens < 1 || voices.size >= MAX_VOICES || spec.volume === 0 || !outputReady()
      || !sampleCamera() || listener.distanceTo(spec.position) >= maxDistance) return;
    const context = audio.ctx;
    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    const pan = context.createStereoPanner?.();
    const voice = { owner, ...spec, source, filter, gain, pan };
    source.buffer = buffer;
    source.playbackRate.value = spec.pitch;
    filter.type = 'lowpass';
    gain.gain.value = 0;
    source.connect(filter);
    filter.connect(gain);
    gain.connect(pan ?? audio.masterGain);
    pan?.connect(audio.masterGain);
    mix(voice, context.currentTime);
    voices.add(voice);
    source.onended = () => release(voice, false);
    source.start();
    tokens--;
  }

  return {
    play(owner, spec) {
      if (spec.preset === 'sample') {
        if (!sampleLoader || !spec.name || !audio?.ctx || !outputReady()) return;
        void sampleLoader.load(audio.ctx, spec)
          .then(buffer => startVoice(owner, spec, buffer))
          .catch(() => {});
        return;
      }
      const context = audio?.ctx;
      if (!context || !outputReady()) return;
      if (bufferContext !== context) {
        buffers.clear();
        bufferContext = context;
      }
      if (!buffers.has(spec.preset)) buffers.set(spec.preset, synthesize(context, spec.preset));
      startVoice(owner, spec, buffers.get(spec.preset));
    },
    update(dt) {
      tokens = Math.min(MAX_VOICES, tokens + dt * VOICES_PER_SECOND);
      if (!voices.size) return;
      if (dt === 0 || !outputReady() || !sampleCamera()) {
        for (const voice of voices) release(voice, true);
        return;
      }
      for (const voice of voices) mix(voice, audio.ctx.currentTime);
    },
    removeOwner(owner) {
      for (const voice of voices) if (voice.owner === owner) release(voice, true);
    },
    dispose() {
      for (const voice of voices) release(voice, true);
      buffers.clear();
    },
  };
}
