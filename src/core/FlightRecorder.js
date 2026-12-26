import { TouchdownGAnalyzer } from '../physics/loadFactor.js';
import { getAircraftSpecs } from '../config/aircraftConfigs.js';

// Observations only: time is integrated in simulation seconds, never wall time.
const FIELDS = ['x', 'z', 'altitudeFt', 'iasKnots', 'gForce', 'pitchDeg', 'rollDeg', 'headingDeg'];
// Four seconds at the normal 120 Hz physics rate.
const PITCH_TRACE_CAPACITY = 480;

export class FlightRecorder {
  constructor({ maxSamples = 18000 } = {}) { this.maxSamples = Math.max(4, maxSamples); }

  start(metadata) {
    this.metadata = { ...metadata };
    this.active = true;
    this.elapsed = 0;
    this.validDuration = 0;
    this.interval = 0.2;
    this.nextSample = 0;
    this.samples = [];
    this.pitchTrace = [];
    this.pitchTraceCursor = 0;
    this.latest = null;
    this.peaks = {};
    this.touchdowns = [];
    this.airborne = 0;
    this.wasOnGround = true;
    this.wasGrounded = true;
    this.stopped = 0;
    this.touchdownAnalyzer = new TouchdownGAnalyzer();
    this.glocIncidents = 0;
    this.wasGLOC = false;
    this.aftermathElapsed = 0;
    this.aftermathNextSample = 0;
    this.aftermathSamples = [];
  }

  update(dt, telemetry, pitchControl) {
    if (!this.active || !Number.isFinite(dt) || dt <= 0) return;
    this.elapsed += dt;
    // Count blackouts on entry, so one long G-LOC is one incident.
    const gloc = Boolean(telemetry.pilot?.isGLOC);
    if (gloc && !this.wasGLOC) this.glocIncidents++;
    this.wasGLOC = gloc;
    if (!FIELDS.every(key => Number.isFinite(telemetry[key]))) return;
    this.validDuration += dt;
    const sample = { timeSec: this.elapsed };
    for (const key of FIELDS) sample[key] = telemetry[key];
    if (pitchControl) {
      sample.pitchControl = Object.fromEntries(Object.entries(pitchControl).map(([key, value]) =>
        [key, Number.isFinite(value) || typeof value === 'boolean' ? value : null]));
      this.pitchTrace[this.pitchTraceCursor] = sample;
      this.pitchTraceCursor = (this.pitchTraceCursor + 1) % PITCH_TRACE_CAPACITY;
    }
    this.latest = sample;
    for (const key of ['altitudeFt', 'iasKnots', 'gForce']) {
      if (!this.peaks[key] || sample[key] > this.peaks[key][key]) this.peaks[key] = sample;
    }

    this.touchdownAnalyzer.recordSample(this.elapsed, telemetry.gForce, dt);
    this.touchdownAnalyzer.update(this.elapsed);

    const isGrounded = Boolean(telemetry.wow ?? (telemetry.mainGearGrounded ?? telemetry.onGround));
    if (!isGrounded) this.airborne += dt;
    else {
      if (!this.wasGrounded && this.airborne >= 1.5 && Number.isFinite(telemetry.touchdownSinkRate)) {
        // Contact sink rate is positive down in m/s; display its magnitude in ft/min.
        const tdRecord = this.touchdownAnalyzer.triggerTouchdown(this.elapsed, telemetry.gForce);
        const specs = getAircraftSpecs(this.metadata?.aircraft);
        const contactG = Math.min(specs.ultimateLoad?.max ?? 3.75, Math.max(0, tdRecord.peakG));
        this.touchdowns.push({
          timeSec: this.elapsed,
          sinkRateFpm: Math.max(0, telemetry.touchdownSinkRate) * 60 / 0.3048,
          contactG,
          _tdRecord: tdRecord
        });
      }
      this.airborne = 0;
    }

    const specs = getAircraftSpecs(this.metadata?.aircraft);
    for (const td of this.touchdowns) {
      if (td._tdRecord && !td._tdRecord.finalized) {
        const peak = this.touchdownAnalyzer.evaluateTouchdown(td._tdRecord, this.elapsed);
        td.contactG = Math.min(specs.ultimateLoad?.max ?? 3.75, Math.max(0, peak));
      }
    }

    this.wasOnGround = Boolean(telemetry.onGround);
    this.wasGrounded = isGrounded;
    this.stopped = this.touchdowns.length && telemetry.onGround && telemetry.groundSpeedKnots < 1
      ? this.stopped + dt : 0;
    if (this.elapsed + 1e-9 >= this.nextSample) {
      this._append(sample);
      this.nextSample = this.elapsed + this.interval;
    }
  }

  recentPitchSamples() {
    return [...this.pitchTrace.slice(this.pitchTraceCursor), ...this.pitchTrace.slice(0, this.pitchTraceCursor)];
  }

  _append(sample) {
    if (this.samples.length >= this.maxSamples) {
      this.samples = this.samples.filter((_, index) => index % 2 === 0);
      this.interval *= 2;
    }
    this.samples.push(sample);
  }

  /**
   * Record post-impact wreckage motion without mutating flight metrics, peaks,
   * durationSec, or share sufficiency (which remain frozen at first impact).
   */
  recordAftermath(dt, telemetry) {
    if (this.active || !this.report || this.report.reason !== 'crash') return;
    if (!Number.isFinite(dt) || dt <= 0) return;
    if (this.aftermathElapsed >= 5) return;
    this.aftermathElapsed += dt;
    if (!FIELDS.every(key => Number.isFinite(telemetry[key]))) return;
    if (this.aftermathElapsed + 1e-9 < this.aftermathNextSample) return;
    const sample = { timeSec: this.elapsed + this.aftermathElapsed };
    for (const key of FIELDS) sample[key] = telemetry[key];
    this.aftermathSamples.push(sample);
    this.aftermathNextSample = this.aftermathElapsed + 0.2;
  }

  getAftermathSamples() {
    return structuredClone(this.aftermathSamples);
  }

  /** `crash` is the collision result that ended the sortie; its localized text is captured once. */
  finish(reason = 'manual', crash = null) {
    if (!this.active) return this.report;
    this.active = false;
    if (this.latest && this.samples.at(-1) !== this.latest) this._append(this.latest);

    const specs = getAircraftSpecs(this.metadata?.aircraft);
    for (const td of this.touchdowns) {
      if (td._tdRecord) {
        const peak = this.touchdownAnalyzer.evaluateTouchdown(td._tdRecord, this.elapsed);
        td.contactG = Math.min(specs.ultimateLoad?.max ?? 3.75, Math.max(0, peak));
        delete td._tdRecord;
      }
    }

    // Snapshots own their data, so a new sortie cannot change an exported report.
    this.report = structuredClone({ version: 2, metadata: this.metadata, reason,
      durationSec: this.elapsed, peaks: this.peaks, touchdowns: this.touchdowns, samples: this.samples,
      glocIncidents: this.glocIncidents,
      recentPitchSamples: this.recentPitchSamples(),
      crash: crash ? { type: crash.type ?? null,
        ...(crash.reason != null ? { reason: crash.reason } : {}),
        name: crash.name ?? null, description: crash.description ?? null,
        speedKnots: Number.isFinite(crash.speedKnots) ? crash.speedKnots : null, timeSec: this.elapsed } : null,
      sufficient: this.validDuration + 1e-9 >= 5 && this.samples.length >= 2,
      units: { time: 's', x: 'm', z: 'm', altitude: 'ft MSL', airspeed: 'kt IAS', attitude: 'deg',
        gForce: 'g (simulator measured load)', sinkRate: 'ft/min positive down',
        impactSpeed: 'kt (world velocity magnitude at collision)' },
      coordinates: 'Three.js world: +Y up; x/z horizontal; altitudeFt = world Y / 0.3048',
    });
    return this.report;
  }
}

export function flightDuration(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}
