import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HelicopterSynthesizer } from '../src/audio/nodes/HelicopterSynthesizer.js';
import { FlightAudio } from '../src/audio/FlightAudio.js';

function createMockAudioContext() {
  class MockAudioParam {
    constructor(val = 0) {
      this.value = val;
    }
    setValueAtTime(v) { this.value = v; }
    setTargetAtTime(v) { this.value = v; }
    exponentialRampToValueAtTime(v) { this.value = v; }
  }

  class MockNode {
    constructor() {
      this.connectedTo = [];
      this.stopped = false;
      this.disconnected = false;
    }
    connect(dest) {
      this.connectedTo.push(dest);
      return dest;
    }
    disconnect() {
      this.disconnected = true;
    }
    start() {}
    stop() {
      this.stopped = true;
    }
  }

  class MockGainNode extends MockNode {
    constructor() {
      super();
      this.gain = new MockAudioParam(1);
    }
  }

  class MockBiquadFilterNode extends MockNode {
    constructor() {
      super();
      this.type = 'lowpass';
      this.frequency = new MockAudioParam(350);
      this.Q = new MockAudioParam(1);
    }
  }

  class MockOscillatorNode extends MockNode {
    constructor() {
      super();
      this.type = 'sine';
      this.frequency = new MockAudioParam(440);
      this.wave = null;
    }
    setPeriodicWave(wave) {
      this.wave = wave;
    }
  }

  class MockCompressorNode extends MockNode {
    constructor() {
      super();
      this.threshold = new MockAudioParam(-12);
      this.knee = new MockAudioParam(8);
      this.ratio = new MockAudioParam(6);
      this.attack = new MockAudioParam(0.002);
      this.release = new MockAudioParam(0.18);
    }
  }

  return class MockAudioContext {
    constructor() {
      this.currentTime = 1.0;
      this.sampleRate = 44100;
      this.state = 'running';
      this.destination = new MockNode();
      this.onstatechange = null;
    }
    createGain() { return new MockGainNode(); }
    createBiquadFilter() { return new MockBiquadFilterNode(); }
    createPeriodicWave(real, imag) { return { real, imag }; }
    createOscillator() { return new MockOscillatorNode(); }
    createDynamicsCompressor() { return new MockCompressorNode(); }
    createBuffer(_ch, size) {
      return { getChannelData: () => new Float32Array(size) };
    }
    createBufferSource() {
      const src = new MockNode();
      src.buffer = null;
      src.loop = false;
      src.playbackRate = new MockAudioParam(1);
      return src;
    }
    resume() {
      this.state = 'running';
      return Promise.resolve();
    }
  };
}

describe('HelicopterSynthesizer (MD 500)', () => {
  it('drives 1/rev shaft spin modulation and blade-passage chop from RPM, blades, and Doppler', () => {
    const MockCtx = createMockAudioContext();
    const ctx = new MockCtx();
    const out = ctx.createGain();
    const noise = ctx.createBuffer(1, 1024, 44100);
    const synth = new HelicopterSynthesizer(ctx, out, noise);

    synth.update(
      { rotorRpmPct: 100, torquePct: 60, iasKnots: 0, groundEffect: 0, engineOn: true },
      2.0,
      { rotorBlades: 5, nominalRpm: 492 },
      1.0,
    );

    // 492 RPM / 60 = 8.2 Hz shaft rate, * 5 blades = 41 Hz BPF
    assert.ok(Math.abs(synth.rotorSpinLfo.frequency.value - 8.2) < 1e-6);
    assert.ok(Math.abs(synth.chopLfo.frequency.value - 8.2) < 1e-6);
    assert.ok(Math.abs(synth.rotorPulse.frequency.value - 41) < 1e-6);
    assert.ok(Math.abs(synth.chopBpfLfo.frequency.value - 41) < 1e-6);
    assert.ok(Math.abs(synth.tailOsc.frequency.value - 98.4) < 1e-6);

    // Rotor spin modulation and deep chop depth must be active
    assert.ok(synth.rotorSpinModGain.gain.value > synth.rotorGain.gain.value * 0.4);
    const totalChopMod = synth.chopModGain.gain.value + synth.chopBpfModGain.gain.value;
    assert.ok(totalChopMod > synth.chopGain.gain.value * 0.85, 'chop modulation should cut deeply between blades');
    assert.ok(totalChopMod < synth.chopGain.gain.value, 'chop modulation should not wrap below zero');

    // Doppler scales shaft, blade-passage, and tail frequencies together
    synth.update(
      { rotorRpmPct: 100, torquePct: 60, iasKnots: 0, groundEffect: 0, engineOn: true },
      2.1,
      { rotorBlades: 5, nominalRpm: 492 },
      1.2,
    );
    assert.ok(Math.abs(synth.rotorSpinLfo.frequency.value - 8.2 * 1.2) < 1e-5);
    assert.ok(Math.abs(synth.rotorPulse.frequency.value - 41 * 1.2) < 1e-5);
    assert.ok(Math.abs(synth.tailOsc.frequency.value - 98.4 * 1.2) < 1e-5);

    // Alternate blade count keeps shaft rate separate from BPF
    synth.update(
      { rotorRpmPct: 100, torquePct: 50, engineOn: true },
      2.2,
      { rotorBlades: 2, nominalRpm: 324 },
      1.0,
    );
    assert.ok(Math.abs(synth.rotorSpinLfo.frequency.value - 5.4) < 1e-6);
    assert.ok(Math.abs(synth.rotorPulse.frequency.value - 10.8) < 1e-6);
  });

  it('keeps filtered turboshaft hum subordinate to rotor chop and silences it during autorotation', () => {
    const MockCtx = createMockAudioContext();
    const ctx = new MockCtx();
    const out = ctx.createGain();
    const synth = new HelicopterSynthesizer(ctx, out, ctx.createBuffer(1, 1024, 44100));

    // Turbine oscillator must route through a lowpass filter, never raw to output
    assert.ok(synth.turbineOsc.connectedTo.includes(synth.turbineFilter));
    assert.equal(synth.turbineFilter.type, 'lowpass');
    assert.ok(synth.turbineFilter.connectedTo.includes(synth.turbineGain));

    synth.update({ rotorRpmPct: 100, torquePct: 70, engineOn: true }, 2.0);
    assert.ok(
      synth.turbineGain.gain.value < synth.rotorGain.gain.value * 0.06,
      `turbine hum (${synth.turbineGain.gain.value}) must stay well below rotor (${synth.rotorGain.gain.value})`,
    );
    assert.ok(
      synth.turbineGain.gain.value < synth.chopGain.gain.value * 0.06,
      `turbine hum (${synth.turbineGain.gain.value}) must stay well below chop (${synth.chopGain.gain.value})`,
    );

    // Autorotation (engine off) drops turbine hum to zero while rotor stays audible
    synth.update({ rotorRpmPct: 95, torquePct: 0, engineOn: false }, 2.5);
    assert.equal(synth.turbineGain.gain.value, 0);
    assert.ok(synth.rotorGain.gain.value > 0.25);
    assert.ok(synth.chopGain.gain.value > 0.25);
  });

  it('responds to forward airspeed BVI slap and ground-effect downwash rumble', () => {
    const MockCtx = createMockAudioContext();
    const ctx = new MockCtx();
    const synth = new HelicopterSynthesizer(ctx, ctx.createGain(), ctx.createBuffer(1, 1024, 44100));

    synth.update({ rotorRpmPct: 100, torquePct: 60, iasKnots: 0, groundEffect: 0 }, 2.0);
    const hoverRotorCutoff = synth.rotorFilter.frequency.value;
    const hoverChopGain = synth.chopGain.gain.value;
    const ogeWashGain = synth.washGain.gain.value;

    synth.update({ rotorRpmPct: 100, torquePct: 60, iasKnots: 120, groundEffect: 0 }, 2.1);
    assert.ok(synth.rotorFilter.frequency.value > hoverRotorCutoff);
    assert.ok(synth.chopGain.gain.value > hoverChopGain);

    synth.update({ rotorRpmPct: 100, torquePct: 60, iasKnots: 0, groundEffect: 1.0 }, 2.2);
    assert.ok(synth.washGain.gain.value > ogeWashGain);
  });

  it('silences airliner avionics pack hiss for helicopters in FlightAudio and cleans up on dispose', () => {
    const prevWindow = globalThis.window;
    globalThis.window = { AudioContext: createMockAudioContext() };
    try {
      const audio = new FlightAudio();
      audio.loadAircraftConfig({
        id: 'MD500',
        audio: { engineType: 'turboshaft', rotorBlades: 5, nominalRpm: 492 },
      });
      audio.init();
      assert.equal(audio.isHelicopter, true);
      assert.equal(audio.packGain.gain.value, 0);

      audio.helicopter.update({ rotorRpmPct: 100, torquePct: 60, engineOn: true }, 10.0);
      audio.helicopter.silence(10.1);
      assert.equal(audio.helicopter.rotorGain.gain.value, 0);
      assert.equal(audio.helicopter.rotorSpinModGain.gain.value, 0);
      assert.equal(audio.helicopter.chopGain.gain.value, 0);
      assert.equal(audio.helicopter.chopModGain.gain.value, 0);
      assert.equal(audio.helicopter.chopBpfModGain.gain.value, 0);
      assert.equal(audio.helicopter.washGain.gain.value, 0);
      assert.equal(audio.helicopter.tailGain.gain.value, 0);
      assert.equal(audio.helicopter.turbineGain.gain.value, 0);

      audio.helicopter.dispose(10.2);
      assert.equal(audio.helicopter.rotorPulse.stopped, true);
      assert.equal(audio.helicopter.rotorSpinLfo.stopped, true);
      assert.equal(audio.helicopter.chopBpfLfo.stopped, true);
      assert.equal(audio.helicopter.washNoise.stopped, true);
      assert.equal(audio.helicopter.turbineFilter.disconnected, true);
    } finally {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  });
});
