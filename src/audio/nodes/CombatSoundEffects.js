/**
 * CombatSoundEffects — tactical weapon & combat audio effects:
 * cannon fire (M61A1 burst), missile launch & in-flight rocket motor roar,
 * flare/chaff dispense pyrotechnics, and ordnance detonation / explosion.
 */
import { propagationDelaySeconds } from '../distanceAcoustics.js';

const GUN_REFERENCE_M = 900;
const GUN_AUDIBLE_RANGE_M = 3500;
const GUN_TARGET_GAIN = 0.14;

export class CombatSoundEffects {
  constructor(ctx, masterGain, ambientBus, onExplosion, isReplayPaused = null) {
    this.ctx = ctx;
    this.masterGain = masterGain;
    this.ambientBus = ambientBus;
    this.onExplosion = onExplosion;
    this.isReplayPaused = isReplayPaused;

    this.gunFireNodes = null;
    this.missileFlightNodes = null;
    this.pendingExplosions = [];
    this._lastAaBurstAt = -Infinity;
    this._lastHeavyAaBurstAt = -Infinity;
    this._lastLightAaBurstAt = -Infinity;
    this._lastAaWhizAt = -Infinity;
    this._lastBulletHitAt = -Infinity;
    this._lastWhizSyncAt = null;
    this._whizzedBullets = new WeakMap();
    this._carrierAlertStates = new Map();
    this._whiteNoise = null;
    this._whiteNoiseContext = null;
  }

  reset() {
    this.stopGunFire();
    this.stopMissileFlight();
    this.cancelPendingExplosions();
    this._lastWhizSyncAt = null;
    this._whizzedBullets = new WeakMap();
    this._carrierAlertStates.clear();
  }

  /** Pause/reset must silence booms whose sound has not arrived yet. */
  cancelPendingExplosions() {
    if (!this.pendingExplosions.length) return;
    const now = this.ctx?.currentTime ?? 0;
    for (const pending of this.pendingExplosions) {
      for (const source of pending.sources) {
        try {
          source.stop(now);
        } catch (error) {
          void error;
        }
      }
    }
    this.pendingExplosions.length = 0;
  }

  whiteNoiseSource() {
    if (!this._whiteNoise || this._whiteNoiseContext !== this.ctx) {
      const rate = this.ctx.sampleRate;
      const buffer = this.ctx.createBuffer(1, rate * 2, rate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this._whiteNoise = buffer;
      this._whiteNoiseContext = this.ctx;
    }
    const source = this.ctx.createBufferSource();
    source.buffer = this._whiteNoise;
    return source;
  }

  effectAttenuation(distance, referenceM) {
    const safeDistance = Math.max(0, Number.isFinite(distance) ? distance : 0);
    return Math.min(1.0, Math.max(0.04, 1 / (1 + safeDistance / referenceM)));
  }

  duckAmbient(depth = 0.3, holdSeconds = 0.4) {
    if (!this.ambientBus || !this.ctx || this.isReplayPaused?.()) return;
    const now = this.ctx.currentTime;
    const gain = this.ambientBus.gain;
    gain.cancelScheduledValues?.(now);
    gain.setValueAtTime(gain.value ?? 1, now);
    gain.linearRampToValueAtTime(Math.max(0.05, Math.min(1, depth)), now + 0.02);
    gain.setTargetAtTime(1, now + holdSeconds, 0.2);
  }

  startGunFire(isMuted, volume, distance = 0) {
    if (!this.ctx || isMuted || volume === 0) return;
    const now = this.ctx.currentTime;
    const safeDistance = Math.max(0, Number.isFinite(distance) ? distance : 0);
    const attenuation = safeDistance >= GUN_AUDIBLE_RANGE_M ? 0 : 1 / (1 + safeDistance / GUN_REFERENCE_M);
    const targetGain = GUN_TARGET_GAIN * attenuation;
    if (targetGain <= 0.001) {
      this.stopGunFire();
      return;
    }
    if (this.gunFireNodes) {
      // The camera can move away from the muzzle while the burst continues.
      this.gunFireNodes.gain.gain.setTargetAtTime(targetGain, now, 0.06);
      return;
    }
    const rate = this.ctx.sampleRate;
    const period = Math.max(1, Math.round(rate / 100));
    const length = Math.max(period * 10, Math.floor(rate * 0.1));
    const buffer = this.ctx.createBuffer(1, length, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      const phase = i % period;
      const envelope = phase < period * 0.3 ? 1 - phase / (period * 0.3) : 0.12;
      data[i] = (Math.random() * 2 - 1) * envelope;
    }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(760, now);
    filter.Q.value = 0.9;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(targetGain, now + 0.03);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    source.start(now);
    this.gunFireNodes = { source, gain };
  }

  stopGunFire() {
    const nodes = this.gunFireNodes;
    if (!nodes) return;
    this.gunFireNodes = null;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    try {
      nodes.gain.gain.cancelScheduledValues(now);
      nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, now);
      nodes.gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);
      nodes.source.stop(now + 0.09);
    } catch (error) {
      void error;
    }
  }

  playMissileLaunch(distance, isMuted, volume) {
    if (!this.ctx || isMuted || volume === 0) return;
    const now = this.ctx.currentTime;
    const attenuation = this.effectAttenuation(distance, 400);
    const duration = 1.6;
    this.duckAmbient(1 - 0.7 * attenuation, 0.45);
    const noise = this.whiteNoiseSource();

    const crack = this.ctx.createBiquadFilter();
    crack.type = 'highpass';
    crack.frequency.setValueAtTime(1800, now);
    const crackGain = this.ctx.createGain();
    crackGain.gain.setValueAtTime(2.0 * attenuation, now);
    crackGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
    noise.connect(crack);
    crack.connect(crackGain);
    crackGain.connect(this.masterGain);

    const roar = this.ctx.createBiquadFilter();
    roar.type = 'bandpass';
    roar.Q.setValueAtTime(0.7, now);
    roar.frequency.setValueAtTime(240, now);
    roar.frequency.exponentialRampToValueAtTime(2600, now + 0.3);
    roar.frequency.exponentialRampToValueAtTime(380, now + duration);
    const roarGain = this.ctx.createGain();
    roarGain.gain.setValueAtTime(2.2 * attenuation, now);
    roarGain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    noise.connect(roar);
    roar.connect(roarGain);
    roarGain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + duration);

    const thump = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(120, now);
    thump.frequency.exponentialRampToValueAtTime(34, now + 0.6);
    thumpGain.gain.setValueAtTime(1.7 * attenuation, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);
    thump.connect(thumpGain);
    thumpGain.connect(this.masterGain);
    thump.start(now);
    thump.stop(now + 0.7);
  }

  playFlareDispense(distance, isMuted, volume) {
    if (!this.ctx || isMuted || volume === 0) return;
    const now = this.ctx.currentTime;
    const attenuation = this.effectAttenuation(distance, 500);
    const duration = 0.9;
    const noise = this.whiteNoiseSource();

    const crack = this.ctx.createBiquadFilter();
    crack.type = 'bandpass';
    crack.Q.setValueAtTime(0.9, now);
    crack.frequency.setValueAtTime(3200, now);
    crack.frequency.exponentialRampToValueAtTime(900, now + 0.35);
    const crackGain = this.ctx.createGain();
    crackGain.gain.setValueAtTime(2.0 * attenuation, now);
    crackGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
    noise.connect(crack);
    crack.connect(crackGain);
    crackGain.connect(this.masterGain);

    const burn = this.ctx.createBiquadFilter();
    burn.type = 'bandpass';
    burn.Q.setValueAtTime(0.6, now);
    burn.frequency.setValueAtTime(1400, now);
    burn.frequency.exponentialRampToValueAtTime(700, now + duration);
    const burnGain = this.ctx.createGain();
    burnGain.gain.setValueAtTime(0.0001, now);
    burnGain.gain.exponentialRampToValueAtTime(0.7 * attenuation, now + 0.03);
    burnGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    noise.connect(burn);
    burn.connect(burnGain);
    burnGain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + duration);

    const thump = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(180, now);
    thump.frequency.exponentialRampToValueAtTime(60, now + 0.18);
    thumpGain.gain.setValueAtTime(1.5 * attenuation, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
    thump.connect(thumpGain);
    thumpGain.connect(this.masterGain);
    thump.start(now);
    thump.stop(now + 0.22);
  }

  playChaffDispense(distance, isMuted, volume) {
    if (!this.ctx || isMuted || volume === 0) return;
    const now = this.ctx.currentTime;
    const attenuation = this.effectAttenuation(distance, 500);
    const duration = 0.28;
    const noise = this.whiteNoiseSource();

    const puff = this.ctx.createBiquadFilter();
    puff.type = 'lowpass';
    puff.frequency.setValueAtTime(1800, now);
    puff.frequency.exponentialRampToValueAtTime(420, now + duration);
    const puffGain = this.ctx.createGain();
    puffGain.gain.setValueAtTime(1.2 * attenuation, now);
    puffGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    noise.connect(puff);
    puff.connect(puffGain);
    puffGain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + duration);

    const thump = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(95, now);
    thump.frequency.exponentialRampToValueAtTime(45, now + 0.14);
    thumpGain.gain.setValueAtTime(1.2 * attenuation, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    thump.connect(thumpGain);
    thumpGain.connect(this.masterGain);
    thump.start(now);
    thump.stop(now + 0.18);
  }

  syncMissileFlight(missiles, cameraPosition, isMuted, volume) {
    if (!this.ctx || isMuted || volume === 0 || !Array.isArray(missiles)) {
      this.stopMissileFlight();
      return;
    }
    let nearest = null;
    let nearestDist = Infinity;
    for (const missile of missiles) {
      if (!missile?.alive || !missile.position) continue;
      const dist = cameraPosition?.distanceTo ? cameraPosition.distanceTo(missile.position) : 0;
      if (dist < nearestDist) {
        nearest = missile;
        nearestDist = dist;
      }
    }
    if (!nearest || nearestDist > 2500) {
      this.stopMissileFlight();
      return;
    }

    const powered = (nearest.propellant ?? 0) > 0;
    const attenuation = 1 / (1 + Math.pow(nearestDist / 220, 1.6));
    const targetGain = (powered ? 0.16 : 0.065) * attenuation;
    if (targetGain < 0.002) {
      this.stopMissileFlight();
      return;
    }

    const now = this.ctx.currentTime;
    if (!this.missileFlightNodes) {
      const rate = this.ctx.sampleRate;
      const buffer = this.ctx.createBuffer(1, rate, rate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      source.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      source.start(now);
      this.missileFlightNodes = { source, filter, gain };
    }

    const proximity = Math.max(0, 1 - nearestDist / 1600);
    const cutoff = (powered ? 550 : 340) + proximity * (powered ? 750 : 500);
    this.missileFlightNodes.filter.Q.setTargetAtTime(powered ? 0.7 : 1.15, now, 0.05);
    this.missileFlightNodes.filter.frequency.setTargetAtTime(cutoff, now, 0.05);
    this.missileFlightNodes.gain.gain.setTargetAtTime(targetGain, now, 0.05);
  }

  stopMissileFlight() {
    const nodes = this.missileFlightNodes;
    if (!nodes) return;
    this.missileFlightNodes = null;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    try {
      nodes.gain.gain.cancelScheduledValues(now);
      nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, now);
      nodes.gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
      nodes.source.stop(now + 0.1);
    } catch (error) {
      void error;
    }
  }

  playExplosion(isWater = false, isMuted = false) {
    if (this.onExplosion) this.onExplosion();
    if (!this.ctx || isMuted) return;
    const now = this.ctx.currentTime;

    // 1. Low-Frequency Subwoofer Detonation Thump
    const bufferSize = Math.floor(this.ctx.sampleRate * 3.5);
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (this.ctx.sampleRate * 0.7));
    }

    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;

    const bassFilter = this.ctx.createBiquadFilter();
    bassFilter.type = 'lowpass';
    bassFilter.frequency.setValueAtTime(isWater ? 180 : 320, now);
    bassFilter.frequency.exponentialRampToValueAtTime(32, now + 2.8);

    const bassGain = this.ctx.createGain();
    bassGain.gain.setValueAtTime(1.4, now);
    bassGain.gain.exponentialRampToValueAtTime(0.001, now + 3.2);

    noiseSrc.connect(bassFilter);
    bassFilter.connect(bassGain);
    bassGain.connect(this.masterGain);
    noiseSrc.start(now);

    // 2. High-Frequency Crunch / Debris
    const crunchBuffer = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * 1.5), this.ctx.sampleRate);
    const cData = crunchBuffer.getChannelData(0);
    for (let i = 0; i < cData.length; i++) {
      cData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (this.ctx.sampleRate * 0.3));
    }

    const crunchSrc = this.ctx.createBufferSource();
    crunchSrc.buffer = crunchBuffer;

    const crunchFilter = this.ctx.createBiquadFilter();
    crunchFilter.type = isWater ? 'bandpass' : 'highpass';
    crunchFilter.frequency.setValueAtTime(isWater ? 600 : 2200, now);
    crunchFilter.frequency.exponentialRampToValueAtTime(isWater ? 180 : 350, now + 1.2);

    const crunchGain = this.ctx.createGain();
    crunchGain.gain.setValueAtTime(isWater ? 1.0 : 0.85, now);
    crunchGain.gain.exponentialRampToValueAtTime(0.001, now + 1.4);

    crunchSrc.connect(crunchFilter);
    crunchFilter.connect(crunchGain);
    crunchGain.connect(this.masterGain);
    crunchSrc.start(now);
  }

  playRemoteExplosion(distance = 0, isWater = false, isMuted = false, options = null) {
    if (!this.ctx || isMuted) return;
    const now = this.ctx.currentTime;
    for (let index = this.pendingExplosions.length - 1; index >= 0; index--) {
      if (this.pendingExplosions[index].endAt <= now) this.pendingExplosions.splice(index, 1);
    }
    const isBomb = Boolean(options?.isBomb);
    const safeDistance = Math.max(0, Number.isFinite(distance) ? distance : 0);
    // Light outruns sound: a detonation kilometres away is heard after the flash.
    const at = now + propagationDelaySeconds(safeDistance);
    const refDistance = isBomb ? 2800 : 1500;
    const volume = Math.min(1.0, Math.max(0.02, 1 / (1 + safeDistance / refDistance)));
    if (isBomb && safeDistance < 1200 && at <= now + 0.05) {
      this.duckAmbient(1 - 0.55 * volume, 0.55);
    }
    const pendingSources = [];
    const rate = this.ctx.sampleRate;

    // 1. Heavy brown-noise blast + sub-bass shockwave (avoids thin white-noise "pop").
    const boomSec = isBomb ? (isWater ? 3.2 : 4.0) : 2.5;
    const decaySec = isBomb ? (isWater ? 0.85 : 1.05) : 0.65;
    const bufferSize = Math.floor(rate * boomSec);
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, rate);
    const data = noiseBuffer.getChannelData(0);
    let brown = 0;
    let subPhase = 0;
    for (let i = 0; i < bufferSize; i++) {
      const t = i / rate;
      const white = Math.random() * 2 - 1;
      brown = brown * 0.965 + white * 0.16;
      const subHz = isWater ? 48 - 22 * Math.min(1, t / 0.5) : 64 - 36 * Math.min(1, t / 0.45);
      subPhase += (2 * Math.PI * subHz) / rate;
      const sub = Math.sin(subPhase) * Math.exp(-t / (isBomb ? 0.35 : 0.22));
      const rumble = Math.tanh((brown * 2.4 + sub * (isBomb ? 0.95 : 0.65)) * (1 + 0.4 * Math.exp(-t / 0.08)));
      const echo = 1 + 0.18 * Math.sin(t * 7.5);
      data[i] = rumble * Math.exp(-i / (rate * decaySec)) * echo;
    }

    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;

    const bassFilter = this.ctx.createBiquadFilter();
    bassFilter.type = 'lowpass';
    bassFilter.Q.setValueAtTime(0.5, at);
    const baseCutoff = isBomb ? (isWater ? 340 : 880) : (isWater ? 240 : 420);
    const cutoff = Math.max(90, baseCutoff - (safeDistance / 4500) * 180);
    bassFilter.frequency.setValueAtTime(cutoff, at);
    bassFilter.frequency.exponentialRampToValueAtTime(75, at + (isBomb ? 2.8 : 2.0));

    const bassGain = this.ctx.createGain();
    bassGain.gain.setValueAtTime((isBomb ? (isWater ? 1.55 : 1.85) : 1.25) * volume, at);
    bassGain.gain.exponentialRampToValueAtTime(0.001, at + (isBomb ? boomSec - 0.15 : 2.2));

    noiseSrc.connect(bassFilter);
    bassFilter.connect(bassGain);
    bassGain.connect(this.masterGain);
    noiseSrc.start(at);
    pendingSources.push(noiseSrc);

    const crackRange = isBomb ? 5500 : 4000;
    const proximity = Math.max(0, 1 - safeDistance / crackRange);
    if (proximity > 0.01) {
      // Water bombs swell into a cascading splash roar; hard-surface bombs add sharp debris crack.
      const crackSec = isBomb ? (isWater ? 1.9 : 1.1) : 0.6;
      const crackSize = Math.floor(rate * crackSec);
      const crackBuffer = this.ctx.createBuffer(1, crackSize, rate);
      const crackData = crackBuffer.getChannelData(0);
      let pink = 0;
      for (let i = 0; i < crackSize; i++) {
        const t = i / rate;
        const white = Math.random() * 2 - 1;
        pink = pink * 0.78 + white * 0.38;
        const env = isWater
          ? Math.min(1, t / 0.14) * Math.exp(-Math.max(0, t - 0.1) / 0.55)
          : Math.exp(-t / (isBomb ? 0.24 : 0.14));
        crackData[i] = (isWater ? pink : white * 0.65 + pink * 0.55) * env;
      }
      const crackSrc = this.ctx.createBufferSource();
      crackSrc.buffer = crackBuffer;
      const crackFilter = this.ctx.createBiquadFilter();
      crackFilter.type = isWater ? 'lowpass' : 'highpass';
      crackFilter.Q.setValueAtTime(0.45, at);
      crackFilter.frequency.setValueAtTime(isWater ? 1350 : 950, at);
      crackFilter.frequency.exponentialRampToValueAtTime(isWater ? 280 : 320, at + crackSec * 0.85);
      const crackGain = this.ctx.createGain();
      const crackLevel = isBomb ? (isWater ? 0.95 : 1.15) : (isWater ? 0.5 : 0.8);
      crackGain.gain.setValueAtTime(crackLevel * volume * proximity, at);
      crackGain.gain.exponentialRampToValueAtTime(0.001, at + crackSec);
      crackSrc.connect(crackFilter);
      crackFilter.connect(crackGain);
      crackGain.connect(this.masterGain);
      crackSrc.start(at);
      pendingSources.push(crackSrc);
    }
    if (at > now) this.pendingExplosions.push({ sources: pendingSources, endAt: at + boomSec + 0.1 });
  }

  playAntiAirBurst(distance = 0, isMuted = false, volume = 1, options = null) {
    if (!this.ctx || isMuted || volume === 0) return;
    const safeDistance = Math.max(0, Number.isFinite(distance) ? distance : 0);
    if (safeDistance >= 4500) return;
    const now = this.ctx.currentTime;
    const heavy = Boolean(options?.heavy);
    // Coalesce heavy and light AA separately so rapid 20mm streams never mute 5" salvos,
    // while allowing overlapping staccato bursts across the carrier's batteries.
    if (heavy) {
      if (now - this._lastHeavyAaBurstAt < 0.09) return;
      this._lastHeavyAaBurstAt = now;
    } else {
      if (now - this._lastLightAaBurstAt < 0.045) return;
      this._lastLightAaBurstAt = now;
    }
    this._lastAaBurstAt = now;

    const attenuation = Math.min(1.0, Math.max(0.04, 1 / (1 + safeDistance / (heavy ? 1800 : 1350))));
    const at = now + propagationDelaySeconds(safeDistance);
    const rounds = heavy ? 1 : Math.max(1, Math.min(12, Math.round(options?.rounds ?? 6)));
    const duration = heavy ? 0.85 : Math.min(1.55, Math.max(0.4, rounds * 0.115));
    const rate = this.ctx.sampleRate;
    const length = Math.max(1, Math.floor(rate * duration));
    const buffer = this.ctx.createBuffer(1, length, rate);
    const data = buffer.getChannelData(0);
    if (heavy) {
      let brown = 0;
      let thumpPhase = 0;
      for (let i = 0; i < length; i++) {
        const t = i / rate;
        const white = Math.random() * 2 - 1;
        brown = brown * 0.95 + white * 0.2;
        const thumpHz = 95 - 55 * Math.min(1, t / 0.16);
        thumpPhase += (2 * Math.PI * thumpHz) / rate;
        const thump = Math.sin(thumpPhase) * Math.exp(-t / 0.11);
        const snap = white * Math.exp(-t / 0.018) * 0.45;
        data[i] = Math.tanh(brown * 1.8 + thump * 0.9 + snap) * Math.exp(-t / 0.24);
      }
    } else {
      const step = Math.max(1, Math.floor((length * 0.88) / rounds));
      let brown = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        brown = brown * 0.9 + white * 0.28;
        const idx = Math.min(rounds - 1, Math.floor(i / step));
        const localT = (i - idx * step) / rate;
        const punch = Math.sin(2 * Math.PI * 115 * localT) * Math.exp(-localT / 0.025);
        const bark = (brown * 1.5 + white * 0.55 + punch * 0.75) * Math.exp(-localT / 0.042);
        const tail = brown * 0.3 * Math.exp(-(i / rate) / Math.max(0.18, duration * 0.45));
        data[i] = Math.tanh(bark + tail);
      }
    }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(0.5, at);
    filter.frequency.setValueAtTime(heavy ? 650 : 1650, at);
    filter.frequency.exponentialRampToValueAtTime(heavy ? 120 : 440, at + duration * 0.85);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime((heavy ? 0.85 : 0.48) * attenuation, at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    source.start(at);
    if (at > now) this.pendingExplosions.push({ sources: [source], endAt: at + duration + 0.05 });
  }

  syncAntiAirWhiz(antiAirVessels = [], cameraPosition = null, isMuted = false, volume = 1) {
    if (!this.ctx || isMuted || volume === 0 || !cameraPosition || !antiAirVessels?.length) return;
    const now = this.ctx.currentTime;
    const maxBackSec = Number.isFinite(this._lastWhizSyncAt)
      ? Math.max(0.12, Math.min(0.25, now - this._lastWhizSyncAt + 0.02))
      : 0.15;
    this._lastWhizSyncAt = now;
    let closest = null;
    for (const vessel of antiAirVessels) {
      for (const battery of vessel?.antiAir ?? []) {
        for (const bullet of battery?.gun?.bullets ?? []) {
          if (!bullet?.alive || !bullet.position || !bullet.velocity) continue;
          const age = bullet.age ?? 0;
          let state = this._whizzedBullets.get(bullet);
          if (!state) {
            state = { lastAge: age, whizzed: false };
            this._whizzedBullets.set(bullet, state);
          } else if (age < state.lastAge) {
            state.whizzed = false;
          }
          state.lastAge = age;
          if (state.whizzed || age < 0.02) continue;

          const vx = bullet.velocity.x;
          const vy = bullet.velocity.y;
          const vz = bullet.velocity.z;
          const speedSq = vx * vx + vy * vy + vz * vz;
          if (speedSq < 100) continue;

          const dx = cameraPosition.x - bullet.position.x;
          const dy = cameraPosition.y - bullet.position.y;
          const dz = cameraPosition.z - bullet.position.z;
          const dot = dx * vx + dy * vy + dz * vz;
          if (dot > 0) continue; // Still approaching; trigger right as it passes.

          const tBack = dot / speedSq;
          if (tBack < -maxBackSec) continue;
          const px = dx - vx * tBack;
          const py = dy - vy * tBack;
          const pz = dz - vz * tBack;
          const perpSq = px * px + py * py + pz * pz;
          const heavy = (bullet.spec?.projectileDiameterM ?? 0) >= 0.08;
          const maxRadius = heavy ? 110 : 65;
          if (perpSq > maxRadius * maxRadius) continue;

          state.whizzed = true;
          const dist = Math.sqrt(perpSq);
          if (!closest || dist < closest.dist) {
            closest = { dist, heavy };
          }
        }
      }
    }
    if (closest) {
      this.playAntiAirWhiz(closest.dist, { heavy: closest.heavy }, isMuted, volume);
    }
  }

  playAntiAirWhiz(distance = 0, options = null, isMuted = false, volume = 1) {
    if (!this.ctx || isMuted || volume === 0) return;
    const heavy = Boolean(options?.heavy);
    const maxRadius = heavy ? 110 : 65;
    const safeDistance = Math.max(0, Number.isFinite(distance) ? distance : 0);
    const proximity = Math.max(0, 1 - safeDistance / maxRadius);
    if (proximity <= 0) return;

    const now = this.ctx.currentTime;
    if (now - this._lastAaWhizAt < 0.055) return;
    this._lastAaWhizAt = now;

    const duration = heavy ? 0.28 : 0.16;
    const noise = this.whiteNoiseSource();
    noise.loop = true;

    const sweep = this.ctx.createBiquadFilter();
    sweep.type = 'bandpass';
    sweep.Q.setValueAtTime(heavy ? 1.8 : 2.4, now);
    sweep.frequency.setValueAtTime(heavy ? 1500 : 3400, now);
    sweep.frequency.exponentialRampToValueAtTime(heavy ? 190 : 480, now + duration);

    const level = (heavy ? 0.55 : 0.42) * volume * (0.25 + 0.75 * proximity * proximity);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    noise.connect(sweep);
    sweep.connect(gain);
    gain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + duration + 0.02);

    if (proximity > 0.35) {
      const snap = this.whiteNoiseSource();
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(1800, now);
      const snapGain = this.ctx.createGain();
      snapGain.gain.setValueAtTime(level * 0.7, now);
      snapGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
      snap.connect(hp);
      hp.connect(snapGain);
      snapGain.connect(this.masterGain);
      snap.start(now);
      snap.stop(now + 0.04);
    }
  }

  syncCarrierAlert(antiAirVessels = [], cameraPosition = null, isMuted = false, volume = 1) {
    if (!this.ctx || isMuted || volume === 0 || !cameraPosition || !antiAirVessels?.length) return;
    const now = this.ctx.currentTime;
    for (const vessel of antiAirVessels) {
      const id = String(vessel?.id ?? vessel?.name ?? '');
      if (!id) continue;
      const engaging = (vessel.antiAir ?? []).some(battery => Boolean(battery?.aim?.targetId));
      const state = this._carrierAlertStates.get(id) ?? { active: false, lastPlayedAt: -Infinity };
      if (!engaging) {
        state.active = false;
        this._carrierAlertStates.set(id, state);
        continue;
      }
      const pos = vessel.position;
      const distance = pos
        ? Math.hypot(cameraPosition.x - pos.x, cameraPosition.y - pos.y, cameraPosition.z - pos.z)
        : 0;
      if (distance >= 2500) continue;
      if (!state.active && now - state.lastPlayedAt >= 25) {
        state.lastPlayedAt = now;
        this.playCarrierGeneralQuarters(distance, isMuted, volume);
      }
      state.active = true;
      this._carrierAlertStates.set(id, state);
    }
  }

  playCarrierGeneralQuarters(distance = 0, isMuted = false, volume = 1) {
    if (!this.ctx || isMuted || volume === 0) return;
    const safeDistance = Math.max(0, Number.isFinite(distance) ? distance : 0);
    if (safeDistance >= 2500) return;
    const now = this.ctx.currentTime;
    const attenuation = Math.min(1.0, Math.max(0.05, 1 / (1 + safeDistance / 750)));
    const level = 0.24 * volume * attenuation;
    const sources = [];

    // 1. General Quarters klaxon: 4 brassy horn pulses (0.42s on / 0.42s off)
    const klaxonFilter = this.ctx.createBiquadFilter();
    klaxonFilter.type = 'bandpass';
    klaxonFilter.frequency.setValueAtTime(950, now);
    klaxonFilter.Q.setValueAtTime(1.6, now);
    const klaxonGain = this.ctx.createGain();
    klaxonGain.gain.setValueAtTime(0.0001, now);
    for (let i = 0; i < 4; i++) {
      const start = now + i * 0.84;
      klaxonGain.gain.setValueAtTime(0.0001, start);
      klaxonGain.gain.linearRampToValueAtTime(level * 0.85, start + 0.02);
      klaxonGain.gain.setValueAtTime(level * 0.85, start + 0.38);
      klaxonGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.44);
    }
    klaxonFilter.connect(klaxonGain);
    klaxonGain.connect(this.masterGain);

    for (const hz of [415, 421]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(hz, now);
      osc.connect(klaxonFilter);
      osc.start(now);
      osc.stop(now + 3.4);
      sources.push(osc);
    }

    // 2. Air-raid siren wail: motor-driven pitch sweep up (240->640 Hz) and down (640->260 Hz)
    const sirenStart = now + 0.2;
    const sirenEnd = now + 6.2;
    const sirenFilter = this.ctx.createBiquadFilter();
    sirenFilter.type = 'lowpass';
    sirenFilter.frequency.setValueAtTime(1400, sirenStart);
    const sirenGain = this.ctx.createGain();
    sirenGain.gain.setValueAtTime(0.0001, sirenStart);
    sirenGain.gain.linearRampToValueAtTime(level * 0.65, sirenStart + 0.9);
    sirenGain.gain.setValueAtTime(level * 0.65, sirenStart + 3.0);
    sirenGain.gain.exponentialRampToValueAtTime(0.0001, sirenEnd);
    sirenFilter.connect(sirenGain);
    sirenGain.connect(this.masterGain);

    const sirenMain = this.ctx.createOscillator();
    sirenMain.type = 'sawtooth';
    sirenMain.frequency.setValueAtTime(240, sirenStart);
    sirenMain.frequency.exponentialRampToValueAtTime(640, sirenStart + 2.4);
    sirenMain.frequency.setValueAtTime(640, sirenStart + 2.8);
    sirenMain.frequency.exponentialRampToValueAtTime(260, sirenEnd);
    sirenMain.connect(sirenFilter);
    sirenMain.start(sirenStart);
    sirenMain.stop(sirenEnd + 0.05);
    sources.push(sirenMain);

    const sirenSub = this.ctx.createOscillator();
    sirenSub.type = 'triangle';
    sirenSub.frequency.setValueAtTime(120, sirenStart);
    sirenSub.frequency.exponentialRampToValueAtTime(320, sirenStart + 2.4);
    sirenSub.frequency.setValueAtTime(320, sirenStart + 2.8);
    sirenSub.frequency.exponentialRampToValueAtTime(130, sirenEnd);
    sirenSub.connect(sirenFilter);
    sirenSub.start(sirenStart);
    sirenSub.stop(sirenEnd + 0.05);
    sources.push(sirenSub);

    this.pendingExplosions.push({ sources, endAt: sirenEnd + 0.1 });
  }

  playBulletHit(distance = 0, options = null, isMuted = false, volume = 1) {
    if (!this.ctx || isMuted || volume === 0) return;
    const safeDistance = Math.max(0, Number.isFinite(distance) ? distance : 0);
    if (safeDistance >= 1200) return;
    const now = this.ctx.currentTime;
    if (now - this._lastBulletHitAt < 0.045) return;
    this._lastBulletHitAt = now;

    const heavy = Boolean(options?.heavy);
    const isPlayer = Boolean(options?.isPlayer) || safeDistance < 25;
    const attenuation = Math.min(1.0, Math.max(0.05, 1 / (1 + safeDistance / 180)));
    const level = (heavy ? 0.65 : 0.45) * (isPlayer ? 1.25 : 1.0) * volume * attenuation;

    // 1. Airframe impact thud
    const thud = this.ctx.createOscillator();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(heavy ? 150 : 210, now);
    thud.frequency.exponentialRampToValueAtTime(55, now + 0.065);
    const thudGain = this.ctx.createGain();
    thudGain.gain.setValueAtTime(0.0001, now);
    thudGain.gain.linearRampToValueAtTime(level * 0.9, now + 0.002);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
    thud.connect(thudGain);
    thudGain.connect(this.masterGain);
    thud.start(now);
    thud.stop(now + 0.085);

    // 2. Metallic skin puncture crack + brief ring
    const crack = this.whiteNoiseSource();
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(heavy ? 1800 : 2500, now);
    bp.Q.setValueAtTime(3.0, now);
    const crackGain = this.ctx.createGain();
    crackGain.gain.setValueAtTime(level * 0.75, now);
    crackGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
    crack.connect(bp);
    bp.connect(crackGain);
    crackGain.connect(this.masterGain);
    crack.start(now);
    crack.stop(now + 0.07);

    const ping = this.ctx.createOscillator();
    ping.type = 'triangle';
    ping.frequency.setValueAtTime(heavy ? 880 : 1220, now);
    const pingGain = this.ctx.createGain();
    pingGain.gain.setValueAtTime(level * 0.3, now);
    pingGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
    ping.connect(pingGain);
    pingGain.connect(this.masterGain);
    ping.start(now);
    ping.stop(now + 0.085);
  }
}
