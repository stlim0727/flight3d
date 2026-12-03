import { PilotHost } from '../pilot/PilotHost.js';
import { PilotPerception } from '../pilot/PilotPerception.js';
import { createBriefing } from '../pilot/PilotProtocol.js';
import { TakeoffMission } from './TakeoffMission.js';
import { LandingMission } from './LandingMission.js';
import { SlalomMission } from './SlalomMission.js';

/** Local, unranked evaluator. Only this loop advances physics while active.
 * A computed command waits one full decision period before it can be applied.
 * Worker waiting consumes wall time, never simulation ticks.
 */
export class MissionRunner {
  constructor(adapter, { hostFactory = () => new PilotHost(),
    yieldFrame = () => new Promise(resolve => setTimeout(resolve, 0)),
    onUpdate = () => {}, paceTick = null, canAdvance = () => true } = {}) {
    this.adapter = adapter;
    this.hostFactory = hostFactory;
    this.yieldFrame = yieldFrame;
    this.onUpdate = onUpdate;
    this.paceTick = paceTick;
    this.canAdvance = canAdvance;
    this.state = 'idle';
    this.generation = 0;
    this.record = null;
  }

  get active() { return this.state === 'preparing' || this.state === 'running'; }

  async start(source, options = {}) {
    if (this.active || this.preparing) throw new Error('A mission is already active or stopping');
    const generation = ++this.generation;
    this.abortPreparation = new AbortController();
    this.state = 'preparing';
    let resolveReady, rejectReady;
    this.readyPromise = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    this.record = { pilotKind: options.pilotKind === 'human' ? 'human' : 'ai', status: 'preparing', reason: null, tick: 0, observations: [],
      commands: [], poses: [], result: null };
    const record = this.record;
    this.notify();
    try {
      this.preparing = true;
      let prepared;
      try { prepared = await this.adapter.prepare({ ...options, signal: this.abortPreparation.signal }); }
      finally { this.preparing = false; }
      if (generation !== this.generation) {
        resolveReady?.(record);
        return record;
      }
      const manifest = prepared.manifest;
      if (manifest.physicsHz !== 120) throw new Error('Unsupported physics rate');
      record.manifest = structuredClone(manifest);
      if (prepared.behaviorRecord) record.behavior = prepared.behaviorRecord;
      if (prepared.effectsRecord) record.effects = prepared.effectsRecord;
      const isValley = manifest.type === 'valley' || manifest.type === 'valley-slalom';
      if (record.pilotKind === 'human' && !isValley) throw new Error('Human mode requires valley mission');
      const pilotSource = prepared.pilotSource ?? source;
      record.source = record.pilotKind === 'ai' ? pilotSource : null;
      record.sensorSeed = options.sensorSeed ?? options.seed ?? 1;
      record.noiseEnabled = options.noise ?? options.environmentProfile !== 'calm-debug-v1';
      const hash = async text => Array.from(new Uint8Array(await crypto.subtle.digest(
        'SHA-256', new TextEncoder().encode(text))), b => b.toString(16).padStart(2, '0')).join('');
      record.sourceHash = record.pilotKind === 'ai' ? await hash(pilotSource) : null;
      record.manifestHash = await hash(JSON.stringify(manifest));
      if (generation !== this.generation) {
        resolveReady?.(record);
        return record;
      }
      this.adapter.acquire({ human: record.pilotKind === 'human' });
      const customEvaluator = this.adapter.createEvaluator?.(manifest);
      if (customEvaluator !== undefined && typeof customEvaluator?.update !== 'function') {
        throw new TypeError('invalid mission evaluator');
      }
      const evaluator = customEvaluator ?? (isValley ? new SlalomMission(manifest) : manifest.id.startsWith('landing')
        ? new LandingMission(manifest) : new TakeoffMission(manifest));
      const perception = new PilotPerception({ sensorSeed: options.sensorSeed ?? options.seed ?? 1,
        noise: options.noise ?? options.environmentProfile !== 'calm-debug-v1',
        physicsHz: 120, mission: manifest.id, runway: { headingDeg: manifest.runwayHeadingDeg,
          elevationM: manifest.runwayThreshold.y } });
      record.briefing = createBriefing(manifest);
      const host = this.host = record.pilotKind === 'ai' ? (prepared.pilotHost ?? this.hostFactory()) : null;
      await host?.start(pilotSource, record.briefing);
      if (generation !== this.generation) {
        resolveReady?.(record);
        return record;
      }
      this.state = this.record.status = 'running';
      resolveReady?.(record);
      let tick = 0, pending = null;
      const period = 24;
      while (generation === this.generation) {
        while (!this.canAdvance() && generation === this.generation) await this.yieldFrame();
        if (generation !== this.generation) break;
        // Order at t: due command, observation, physics, completed-tick judging.
        if (pending) {
          this.adapter.apply(pending.command);
          this.record.commands.push({ ...pending, applyTick: tick });
        }
        const snapshotAtDecision = this.adapter.snapshot(tick);
        const behaviorStep = this.adapter.stepBehavior?.(tick, snapshotAtDecision);
        if (behaviorStep) await behaviorStep;
        const effectsStep = this.adapter.stepEffects?.(tick, snapshotAtDecision);
        if (effectsStep) await effectsStep;
        if (generation !== this.generation) break;
        const observation = this.adapter.observe?.(perception, snapshotAtDecision, tick, evaluator)
          ?? perception.sample(snapshotAtDecision, tick);
        this.record.observations.push({ sampleTick: tick, observation });
        this.notify();
        if (generation !== this.generation) break;
        const command = await host?.tick(observation, { sampleTick: tick });
        if (generation !== this.generation) break;
        pending = host ? { command, sampleTick: tick, scheduledTick: tick + period } : null;
        for (let i = 0; i < period; i++) {
          while (!this.canAdvance() && generation === this.generation) await this.yieldFrame();
          if (this.paceTick) await this.paceTick(tick + 1, manifest.physicsHz);
          while (!this.canAdvance() && generation === this.generation) await this.yieldFrame();
          if (generation !== this.generation) break;
          this.adapter.step();
          const snapshot = this.adapter.snapshot(++tick);
          perception.updateContact(snapshot.weightOnWheels, tick);
          const result = evaluator.update(snapshot);
          this.record.result = result;
          this.record.tick = tick;
          const behaviorTransition = this.adapter.stepBehaviorTransition?.(tick);
          if (behaviorTransition) await behaviorTransition;
          this.adapter.updateEffects?.((tick + 1) / manifest.physicsHz);
          const effectsTransition = this.adapter.stepEffectsTransition?.(tick, this.adapter.current?.recoveryPhase);
          if (effectsTransition) await effectsTransition;
          if (generation !== this.generation) break;
          if (tick % period === 0 || result.status !== 'running') {
            this.record.poses.push({ tick, ...this.adapter.pose?.(),
              runwayS: snapshot.runwayS,
              iasKnots: snapshot.iasKnots, heightM: snapshot.heightAboveRunwayM,
              centerlineOffsetM: snapshot.centerlineOffsetM });
          }
          if (result.status !== 'running') {
            this.state = this.record.status = result.status;
            this.record.reason = result.reason;
            this.notify();
            return this.record;
          }
        }
        if (generation !== this.generation) break;
        this.notify();
        await this.yieldFrame();
      }
    } catch (error) {
      if (generation === this.generation) {
        this.state = this.record.status = 'failed';
        this.record.reason = error.code ?? (/invalid-scenario|infrastructure-error/.exec(error.message)?.[0])
          ?? 'pilot-or-runtime-error';
        this.record.detail = error.message;
        if (this.record.result) this.record.result = { ...this.record.result, status: 'failed', reason: this.record.reason };
        this.notify();
      }
      rejectReady?.(error);
    } finally {
      resolveReady?.(record);
      if (generation === this.generation) {
        this.host?.stop();
        this.host = null;
        await this.adapter.release(this.record?.reason ?? null);
      }
    }
    return record;
  }

  stop(reason = 'manual-takeover') {
    if (!this.active) return;
    ++this.generation;
    this.abortPreparation?.abort();
    this.host?.stop(reason);
    this.host = null;
    this.state = this.record.status = 'aborted';
    this.record.reason = reason;
    if (this.record.result) this.record.result = { ...this.record.result, status: 'aborted', reason };
    this.adapter.release(reason);
    this.notify();
  }

  notify() { this.onUpdate(this.record); }
}
