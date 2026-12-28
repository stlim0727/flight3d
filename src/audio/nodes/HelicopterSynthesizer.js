/**
 * HelicopterSynthesizer — procedural MD 500 turboshaft & 5-blade rotor sound.
 *
 * Driven continuously by HelicopterPhysics telemetry:
 *   - Main rotor blade-passage thump/slap at BPF = (RPM / 60) * blades (~41 Hz @ 100% Nr),
 *     with audible mid-bass harmonics and 1/rev shaft-rate (~8.2 Hz) rotational pulsing
 *     ("wocka-wocka / thwop-thwop") so the spinning rotor disk is unmistakable
 *   - Deeply modulated rotor air-chop noise (1/rev spin sweep + blade-passage chop),
 *     sharpening with collective/torque load and forward airspeed (BVI / blade slap)
 *   - Low-frequency turbulent rotor downwash rumble (boosted in ground effect)
 *   - Crisp 2-blade tail-rotor buzz (~98 Hz @ 100% Nr, scales with anti-torque load)
 *   - Subtle, filtered Allison 250-C20B turboshaft hum (fades out on engine-off autorotation)
 */
export class HelicopterSynthesizer {
  constructor(ctx, outputNode, noiseBuffer) {
    this.ctx = ctx;
    this.outputNode = outputNode;
    const now = ctx.currentTime;

    // 1. Main rotor blade-passage pressure pulse (punchy low-mid thump/slap)
    // Weighted toward harmonics 2-8 (~82-328 Hz @ 41 Hz BPF) so individual rotor
    // beats remain clearly audible on laptop and phone speakers, not just subwoofers.
    const pulseReal = new Float32Array(25);
    const pulseImag = new Float32Array(25);
    for (let h = 1; h < pulseReal.length; h++) {
      const env = 1 / (1 + (h / 5.5) ** 1.7);
      pulseReal[h] = env;
      pulseImag[h] = -0.35 * env;
    }
    this.rotorPulse = ctx.createOscillator();
    this.rotorPulse.setPeriodicWave(ctx.createPeriodicWave(pulseReal, pulseImag));
    this.rotorPulse.frequency.setValueAtTime(41, now);
    this.rotorFilter = ctx.createBiquadFilter();
    this.rotorFilter.type = 'lowpass';
    this.rotorFilter.frequency.setValueAtTime(520, now);
    this.rotorFilter.Q.setValueAtTime(1.1, now);
    this.rotorGain = ctx.createGain();
    this.rotorGain.gain.setValueAtTime(0, now);

    // 1/rev shaft-rate modulation (~8.2 Hz @ 492 RPM) creates the unmistakable
    // spinning rotor throb instead of a flat continuous 41 Hz hum.
    const spinReal = new Float32Array(4);
    const spinImag = new Float32Array(4);
    spinReal[1] = 0.72;
    spinImag[1] = -0.18;
    spinReal[2] = 0.28;
    spinReal[3] = 0.08;
    this.rotorSpinLfo = ctx.createOscillator();
    this.rotorSpinLfo.setPeriodicWave(ctx.createPeriodicWave(spinReal, spinImag));
    this.rotorSpinLfo.frequency.setValueAtTime(8.2, now);
    this.rotorSpinModGain = ctx.createGain();
    this.rotorSpinModGain.gain.setValueAtTime(0, now);

    this.rotorPulse.connect(this.rotorFilter);
    this.rotorFilter.connect(this.rotorGain);
    this.rotorGain.connect(outputNode);
    this.rotorSpinLfo.connect(this.rotorSpinModGain);
    this.rotorSpinModGain.connect(this.rotorGain.gain);
    this.rotorPulse.start();
    this.rotorSpinLfo.start();

    // 2. Deeply chopped rotor blade air-slicing ("whop-whop" / "wocka-wocka") noise.
    // Modulated by both the 1/rev shaft spin sweep and the blade-passage chop LFO.
    this.chopNoise = ctx.createBufferSource();
    this.chopNoise.buffer = noiseBuffer;
    this.chopNoise.loop = true;
    this.chopFilter = ctx.createBiquadFilter();
    this.chopFilter.type = 'bandpass';
    this.chopFilter.frequency.setValueAtTime(520, now);
    this.chopFilter.Q.setValueAtTime(0.65, now);
    this.chopGain = ctx.createGain();
    this.chopGain.gain.setValueAtTime(0, now);

    this.chopLfo = ctx.createOscillator();
    this.chopLfo.setPeriodicWave(ctx.createPeriodicWave(spinReal, spinImag));
    this.chopLfo.frequency.setValueAtTime(8.2, now);
    this.chopModGain = ctx.createGain();
    this.chopModGain.gain.setValueAtTime(0, now);

    this.chopBpfLfo = ctx.createOscillator();
    this.chopBpfLfo.type = 'triangle';
    this.chopBpfLfo.frequency.setValueAtTime(41, now);
    this.chopBpfModGain = ctx.createGain();
    this.chopBpfModGain.gain.setValueAtTime(0, now);

    this.chopNoise.connect(this.chopFilter);
    this.chopFilter.connect(this.chopGain);
    this.chopGain.connect(outputNode);
    this.chopLfo.connect(this.chopModGain);
    this.chopModGain.connect(this.chopGain.gain);
    this.chopBpfLfo.connect(this.chopBpfModGain);
    this.chopBpfModGain.connect(this.chopGain.gain);
    this.chopLfo.start();
    this.chopBpfLfo.start();
    this.chopNoise.start();

    // 3. Low-frequency turbulent rotor downwash rumble (builds with load & ground effect)
    this.washNoise = ctx.createBufferSource();
    this.washNoise.buffer = noiseBuffer;
    this.washNoise.loop = true;
    this.washFilter = ctx.createBiquadFilter();
    this.washFilter.type = 'lowpass';
    this.washFilter.frequency.setValueAtTime(220, now);
    this.washFilter.Q.setValueAtTime(0.9, now);
    this.washGain = ctx.createGain();
    this.washGain.gain.setValueAtTime(0, now);
    this.washNoise.connect(this.washFilter);
    this.washFilter.connect(this.washGain);
    this.washGain.connect(outputNode);
    this.washNoise.start();

    // 4. Tail rotor buzz (2-blade @ ~2952 RPM -> ~98.4 Hz)
    this.tailOsc = ctx.createOscillator();
    this.tailOsc.type = 'sawtooth';
    this.tailOsc.frequency.setValueAtTime(98.4, now);
    this.tailFilter = ctx.createBiquadFilter();
    this.tailFilter.type = 'bandpass';
    this.tailFilter.frequency.setValueAtTime(360, now);
    this.tailFilter.Q.setValueAtTime(1.2, now);
    this.tailGain = ctx.createGain();
    this.tailGain.gain.setValueAtTime(0, now);
    this.tailOsc.connect(this.tailFilter);
    this.tailFilter.connect(this.tailGain);
    this.tailGain.connect(outputNode);
    this.tailOsc.start();

    // 5. Subtle filtered turboshaft compressor hum (Allison 250-C20B character).
    // Kept low-passed and well below the rotor chop so it never sounds like a whistle.
    this.turbineOsc = ctx.createOscillator();
    this.turbineOsc.type = 'triangle';
    this.turbineOsc.frequency.setValueAtTime(1350, now);
    this.turbineFilter = ctx.createBiquadFilter();
    this.turbineFilter.type = 'lowpass';
    this.turbineFilter.frequency.setValueAtTime(1500, now);
    this.turbineFilter.Q.setValueAtTime(0.7, now);
    this.turbineGain = ctx.createGain();
    this.turbineGain.gain.setValueAtTime(0, now);
    this.turbineOsc.connect(this.turbineFilter);
    this.turbineFilter.connect(this.turbineGain);
    this.turbineGain.connect(outputNode);
    this.turbineOsc.start();
  }

  /**
   * Update procedural helicopter audio from continuous telemetry.
   *
   * @param {object} state - Telemetry fields read by this synthesizer:
   * @param {number} [state.rotorRpmPct=100] - Main rotor RPM percentage (clamped to 0–125%)
   * @param {number} [state.torquePct=40] - Torque percentage (clamped to 0–125%)
   * @param {number} [state.iasKnots=0] - Indicated airspeed in knots (drives BVI slap brightness)
   * @param {number} [state.groundEffect=0] - Ground effect factor (0–1, boosts downwash rumble)
   * @param {boolean} [state.engineOn=true] - Turboshaft running state (`false` fades out turbine hum)
   * @param {number} now - Web Audio `AudioContext.currentTime` in seconds
   * @param {object} [profile]
   * @param {number} [profile.rotorBlades=5] - Main rotor blade count
   * @param {number} [profile.nominalRpm=492] - Main rotor 100% Nr RPM
   * @param {number} [doppler=1] - Pitch multiplier (clamped to 0.5–1.5)
   */
  update(state, now, profile = {}, doppler = 1) {
    const pitch = Number.isFinite(doppler) ? Math.max(0.5, Math.min(1.5, doppler)) : 1;
    const rpmFrac = Math.max(0, Math.min(1.25, (state.rotorRpmPct ?? 100) / 100));
    const torqueFrac = Math.max(0, Math.min(1.25, (state.torquePct ?? 40) / 100));
    const speedFrac = Math.max(0, Math.min(1, (state.iasKnots ?? 0) / 130));
    const groundEffect = Math.max(0, Math.min(1, state.groundEffect ?? 0));
    const engineOn = state.engineOn !== false;
    const blades = Math.max(1, profile.rotorBlades ?? 5);
    const nominalRpm = profile.nominalRpm ?? 492;

    // Shaft rotational frequency (492 RPM / 60 = 8.2 Hz) and blade-passage frequency (5 * 8.2 = 41 Hz)
    const shaftHz = Math.max(0.5, (nominalRpm / 60) * rpmFrac * pitch);
    const mainBpf = Math.max(2, shaftHz * blades);
    // Tail rotor is geared ~6x main rotor speed (2 blades)
    const tailBpf = Math.max(4, shaftHz * 6 * 2);
    // Load factor makes blades bite louder when collective / torque increases
    const load = 0.35 + torqueFrac * 0.65;

    // Main rotor blade-passage thump with strong 1/rev spinning pulse
    const rotorBaseGain = rpmFrac * (0.30 + load * 0.28 + speedFrac * 0.08);
    this.rotorPulse.frequency.setTargetAtTime(mainBpf, now, 0.05);
    this.rotorFilter.frequency.setTargetAtTime(340 + load * 320 + speedFrac * 240, now, 0.08);
    this.rotorGain.gain.setTargetAtTime(rotorBaseGain, now, 0.06);
    this.rotorSpinLfo.frequency.setTargetAtTime(shaftHz, now, 0.05);
    this.rotorSpinModGain.gain.setTargetAtTime(rotorBaseGain * 0.48, now, 0.06);

    // Deeply modulated air-chop noise: 1/rev spin sweep + blade-passage flutter
    const chopBaseGain = rpmFrac * (0.28 + load * 0.26 + speedFrac * 0.14);
    this.chopLfo.frequency.setTargetAtTime(shaftHz, now, 0.05);
    this.chopBpfLfo.frequency.setTargetAtTime(mainBpf, now, 0.05);
    this.chopFilter.frequency.setTargetAtTime(380 + rpmFrac * 220 + torqueFrac * 180 + speedFrac * 280, now, 0.08);
    this.chopNoise.playbackRate?.setTargetAtTime(pitch, now, 0.08);
    this.chopGain.gain.setTargetAtTime(chopBaseGain, now, 0.06);
    this.chopModGain.gain.setTargetAtTime(chopBaseGain * 0.62, now, 0.06);
    this.chopBpfModGain.gain.setTargetAtTime(chopBaseGain * 0.30, now, 0.06);

    // Turbulent downwash rumble (heavier in hover/ground effect and at high torque)
    const washLevel = rpmFrac * (0.14 + load * 0.18 + groundEffect * 0.14);
    this.washFilter.frequency.setTargetAtTime(160 + load * 120 + groundEffect * 70, now, 0.10);
    this.washNoise.playbackRate?.setTargetAtTime(pitch, now, 0.08);
    this.washGain.gain.setTargetAtTime(washLevel, now, 0.10);

    // Tail rotor buzz (anti-torque thrust rises with main rotor torque)
    this.tailOsc.frequency.setTargetAtTime(tailBpf, now, 0.05);
    this.tailFilter.frequency.setTargetAtTime(280 + rpmFrac * 200 + torqueFrac * 120, now, 0.08);
    this.tailGain.gain.setTargetAtTime(rpmFrac * (0.045 + torqueFrac * 0.035), now, 0.08);

    // Subtle filtered turboshaft hum (far beneath the rotor chop; zero during autorotation)
    const turbineLevel = engineOn ? rpmFrac * (0.008 + torqueFrac * 0.012) : 0;
    this.turbineOsc.frequency.setTargetAtTime((1250 + torqueFrac * 420) * pitch, now, 0.10);
    this.turbineFilter.frequency.setTargetAtTime((1400 + torqueFrac * 450) * pitch, now, 0.10);
    this.turbineGain.gain.setTargetAtTime(turbineLevel, now, 0.12);
  }

  silence(now, timeConstant = 0.05) {
    for (const g of [
      this.rotorGain, this.rotorSpinModGain,
      this.chopGain, this.chopModGain, this.chopBpfModGain,
      this.washGain, this.tailGain, this.turbineGain,
    ]) {
      g?.gain.setTargetAtTime(0, now, timeConstant);
    }
  }

  dispose(when = this.ctx?.currentTime ?? 0) {
    for (const src of [
      this.rotorPulse, this.rotorSpinLfo,
      this.chopNoise, this.chopLfo, this.chopBpfLfo,
      this.washNoise, this.tailOsc, this.turbineOsc,
    ]) {
      try {
        src?.stop(when);
      } catch (error) {
        void error;
      }
    }
    for (const node of [
      this.rotorPulse, this.rotorFilter, this.rotorSpinLfo, this.rotorSpinModGain, this.rotorGain,
      this.chopNoise, this.chopFilter, this.chopLfo, this.chopModGain, this.chopBpfLfo, this.chopBpfModGain, this.chopGain,
      this.washNoise, this.washFilter, this.washGain,
      this.tailOsc, this.tailFilter, this.tailGain,
      this.turbineOsc, this.turbineFilter, this.turbineGain,
    ]) {
      try {
        node?.disconnect();
      } catch (error) {
        void error;
      }
    }
  }
}
