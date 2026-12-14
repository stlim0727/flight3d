/**
 * ImpactSoundEffects — collision sounds that depend on what was struck:
 * a continuous metal scrape while body patches slide along the ground,
 * structural snaps, a knock when a body patch first touches, splintering
 * tree crunches, and a layered water impact (slap, spray, settling hiss).
 *
 * Voices are filtered noise, sine thumps and impulse trains, after the
 * reference event voices in Rolandjg/fableflight `audio.rs`.
 */

const SCRAPE_ATTACK_S = 0.025;
/** Short enough that separation is heard as the scrape stopping. */
const SCRAPE_RELEASE_S = 0.06;
const SCRAPE_GAIN = 1.0;

const rand = (low, high) => low + Math.random() * (high - low);

export class ImpactSoundEffects {
  constructor(ctx, contactOutput) {
    this.ctx = ctx;
    this.contactOutput = contactOutput;
    this._noise = null;
    this.scrapeLevel = 0;

    // Scrape: noise through a broad metal band and a narrow screech band,
    // with a soil grind underneath; a random flutter keeps it from hissing evenly.
    const now = ctx.currentTime;
    this.scrapeSource = this.noiseSource();
    this.scrapeSource.loop = true;
    this.scrapeLow = ctx.createBiquadFilter();
    this.scrapeLow.type = 'bandpass';
    this.scrapeLow.frequency.setValueAtTime(1200, now);
    this.scrapeLow.Q.setValueAtTime(1.5, now);
    this.scrapeHigh = ctx.createBiquadFilter();
    this.scrapeHigh.type = 'bandpass';
    this.scrapeHigh.frequency.setValueAtTime(3600, now);
    this.scrapeHigh.Q.setValueAtTime(4, now);
    this.scrapeGrind = ctx.createBiquadFilter();
    this.scrapeGrind.type = 'lowpass';
    this.scrapeGrind.frequency.setValueAtTime(220, now);
    this.scrapeGrind.Q.setValueAtTime(0.8, now);
    this.scrapeHighGain = ctx.createGain();
    this.scrapeHighGain.gain.setValueAtTime(0.7, now);
    this.scrapeGrindGain = ctx.createGain();
    this.scrapeGrindGain.gain.setValueAtTime(0.4, now);
    this.scrapeMod = ctx.createGain();
    this.scrapeMod.gain.setValueAtTime(1, now);
    this.scrapeGain = ctx.createGain();
    this.scrapeGain.gain.setValueAtTime(0, now);

    this.scrapeSource.connect(this.scrapeLow);
    this.scrapeSource.connect(this.scrapeHigh);
    this.scrapeSource.connect(this.scrapeGrind);
    this.scrapeLow.connect(this.scrapeMod);
    this.scrapeHigh.connect(this.scrapeHighGain);
    this.scrapeHighGain.connect(this.scrapeMod);
    this.scrapeGrind.connect(this.scrapeGrindGain);
    this.scrapeGrindGain.connect(this.scrapeMod);
    this.scrapeMod.connect(this.scrapeGain);
    this.scrapeGain.connect(contactOutput);
    this.scrapeSource.start();
  }

  noiseBuffer() {
    if (!this._noise) {
      const rate = this.ctx.sampleRate;
      const buffer = this.ctx.createBuffer(1, rate * 2, rate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this._noise = buffer;
    }
    return this._noise;
  }

  noiseSource() {
    const source = this.ctx.createBufferSource();
    source.buffer = this.noiseBuffer();
    return source;
  }

  /** Follows `bodyScrapeState`; an absent or separated contact releases at once. */
  updateScrape(scrape, now) {
    const level = Math.max(0, Number.isFinite(scrape?.level) ? scrape.level : 0);
    const rising = level > this.scrapeLevel;
    this.scrapeLevel = level;
    this.scrapeGain.gain.setTargetAtTime(level * SCRAPE_GAIN, now, rising ? SCRAPE_ATTACK_S : SCRAPE_RELEASE_S);
    if (level <= 0) return;
    const soil = Math.max(0, Math.min(1, scrape.soil ?? 0));
    const pitch = (0.8 + 0.25 * Math.min(1, (scrape.speed ?? 0) / 30)) * (1 - 0.5 * soil);
    this.scrapeLow.frequency.setTargetAtTime(1200 * pitch, now, 0.05);
    this.scrapeHigh.frequency.setTargetAtTime(3600 * pitch, now, 0.05);
    // Soil smothers the screech and turns the slide into a grinding rumble.
    this.scrapeHighGain.gain.setTargetAtTime(0.7 * (1 - 0.8 * soil), now, 0.05);
    this.scrapeGrindGain.gain.setTargetAtTime(0.4 + 1.2 * soil, now, 0.05);
    this.scrapeMod.gain.setTargetAtTime(Math.max(0, 0.6 + 0.5 * (Math.random() * 2 - 1)), now, 0.02);
  }

  silence(now, timeConstant = 0.04) {
    this.scrapeLevel = 0;
    this.scrapeGain?.gain.setTargetAtTime(0, now, timeConstant);
  }

  /** Something on the airframe breaking: a crack, ringing metal, crackle and a thud. */
  playSnap(severity = 1, output = this.contactOutput) {
    const s = Math.min(2, Math.max(0, severity));
    if (s <= 0) return;
    const at = this.ctx.currentTime;
    this.noiseLayer(output, { at, dur: 0.45, type: 'bandpass', f0: 2800, f1: 1100, q: 0.8, amp: 0.55 * s, decay: 0.1 });
    this.noiseLayer(output, { at, dur: 0.45, type: 'bandpass', f0: rand(500, 900), q: 35, amp: 2.0 * s, decay: 0.14 });
    this.noiseLayer(output, { at, dur: 0.45, type: 'bandpass', f0: rand(1300, 2600), q: 45, amp: 1.5 * s, decay: 0.1 });
    this.pulseLayer(output, { at, dur: 0.45, r0: 300, r1: 30, amp: 0.25 * s, f0: 1800, q: 2 });
    this.toneLayer(output, { at, dur: 0.4, f0: 55, f1: 38, amp: 0.45 * s, decay: 0.12 });
  }

  /** A body patch meeting the ground: a dull metal knock. */
  playKnock(severity = 1, output = this.contactOutput) {
    const s = Math.min(2, Math.max(0, severity));
    if (s <= 0) return;
    const at = this.ctx.currentTime;
    this.toneLayer(output, { at, dur: 0.25, f0: rand(80, 95), f1: 60, amp: 0.35 * s, decay: 0.06 });
    this.noiseLayer(output, { at, dur: 0.2, type: 'lowpass', f0: 900, f1: 500, q: 1.2, amp: 0.4 * s, decay: 0.03 });
    this.noiseLayer(output, { at, dur: 0.22, type: 'bandpass', f0: rand(240, 320), q: 2.2, amp: 0.35 * s, decay: 0.06 });
  }

  /** Ploughing through a tree: splintering crackle, bright debris, a low thud. */
  playCrunch(severity = 1, output = this.contactOutput) {
    const s = Math.min(2, Math.max(0, severity));
    if (s <= 0) return;
    const at = this.ctx.currentTime;
    this.pulseLayer(output, { at, dur: 0.9, r0: 160, r1: 15, amp: 0.9 * s, f0: rand(800, 1100), q: 3 });
    this.pulseLayer(output, { at, dur: 0.7, r0: 220, r1: 25, amp: 0.6 * s, f0: rand(2200, 3000), q: 4 });
    this.noiseLayer(output, { at, dur: 0.8, type: 'bandpass', f0: 4200, f1: 3000, q: 0.7, amp: 0.6 * s, decay: 0.25 });
    this.toneLayer(output, { at, dur: 0.3, f0: 70, f1: 45, amp: 0.5 * s, decay: 0.06 });
  }

  /**
   * Water entry in three layers: the slap (thump and torn water), the sheet
   * of spray breaking up, then droplets raining back as a settling hiss.
   */
  playWaterImpact(severity = 1, output = this.contactOutput) {
    const s = Math.min(2, Math.max(0, severity));
    if (s <= 0) return;
    const at = this.ctx.currentTime;
    const level = Math.min(1.3, 0.3 + 0.5 * s);
    this.toneLayer(output, { at, dur: 1.4, f0: rand(42, 55), f1: 28, amp: 1.1 * level, decay: 0.2 });
    this.noiseLayer(output, { at, dur: 1.4, type: 'lowpass', f0: 1100, f1: 240, q: 0.6, amp: 1.0 * level, decay: 0.3 });
    this.noiseLayer(output, { at: at + 0.04, dur: 2.6, type: 'bandpass', f0: 2400, f1: 650, q: 0.5, amp: 0.7 * level, decay: 0.8 });
    const settle = at + rand(0.7, 1.1) * Math.sqrt(Math.max(0.25, s));
    this.noiseLayer(output, { at: settle, dur: 3.6, type: 'bandpass', f0: 5200, f1: 2600, q: 0.6, amp: 0.35 * level, decay: 1.6 });
    this.pulseLayer(output, { at: settle, dur: 3.0, r0: 900, r1: 60, amp: 0.3 * level, f0: rand(2600, 3400), q: 2.5 });
  }

  noiseLayer(output, { at, dur, type, f0, f1 = f0, q, amp, decay }) {
    const source = this.noiseSource();
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(f0, at);
    if (f1 !== f0) filter.frequency.exponentialRampToValueAtTime(f1, at + dur);
    filter.Q.setValueAtTime(q, at);
    this.envelope(source, filter, output, { at, dur, amp, decay });
  }

  toneLayer(output, { at, dur, f0, f1, amp, decay }) {
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, at);
    osc.frequency.exponentialRampToValueAtTime(f1, at + dur);
    this.envelope(osc, null, output, { at, dur, amp, decay });
  }

  /** Random clicks whose rate glides from r0 to r1 per second, rung through a band. */
  pulseLayer(output, { at, dur, r0, r1, amp, f0, q }) {
    const rate = this.ctx.sampleRate;
    const length = Math.ceil(rate * dur);
    const buffer = this.ctx.createBuffer(1, length, rate);
    const data = buffer.getChannelData(0);
    let t = 0;
    while (t < dur) {
      const fraction = t / dur;
      const pulseRate = r0 + (r1 - r0) * fraction;
      const start = Math.floor(t * rate);
      const height = (Math.random() * 0.6 + 0.4) * (1 - fraction) * (Math.random() < 0.5 ? -1 : 1);
      for (let k = 0; k < 48 && start + k < length; k++) data[start + k] += height * Math.exp(-k / 8);
      t += (0.3 + Math.random() * 1.4) / Math.max(1, pulseRate);
    }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(f0, at);
    filter.Q.setValueAtTime(q, at);
    this.envelope(source, filter, output, { at, dur, amp, decay: null });
  }

  envelope(source, filter, output, { at, dur, amp, decay }) {
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(amp, at);
    if (decay) gain.gain.setTargetAtTime(0, at, decay);
    if (filter) {
      source.connect(filter);
      filter.connect(gain);
    } else {
      source.connect(gain);
    }
    gain.connect(output);
    source.onended = () => {
      try {
        source.disconnect();
        filter?.disconnect();
        gain.disconnect();
      } catch (error) {
        void error;
      }
    };
    source.start(at);
    source.stop(at + dur);
  }
}
