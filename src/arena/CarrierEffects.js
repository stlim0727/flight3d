import { AdditiveBlending, Color, Group, Mesh, MeshBasicMaterial, PlaneGeometry, SphereGeometry, DoubleSide } from 'three';
import { createWakeTexture } from '../environment/ShipAssets.js';
import { createAddonBehaviorWorker } from '../addons/runtime/addonBehaviorWorker.js';
import { MAX_BEHAVIOR_SOURCE_BYTES } from '../addons/runtime/behaviorLimits.js';
import { CARRIER_EFFECTS_KIND } from './carrierBehaviorProtocol.js';
import { loadVerifiedAddonSource } from '../addons/runtime/loadVerifiedAddonSource.js';

const REVIEWED_DIGESTS = new Set([
  // Keep the original digest for previously pinned scenarios.
  '533821bc0b2fe2ba05643357a6e3b96afc592d50a42f1bbceb89cd6ae0b54ce8',
  // stlim0727/flight3d-pacific-war#51 updated steam placement and wake size.
  '0af704d6a15b9716ea58e65190ecdf4e3d479c5268f8f69047cd8c0293e26b13',
]);
const MAX_EMITTERS_PER_TICK = 4;
const MAX_LIVE_EMITTERS = 48;
const MAX_LIFE_SEC = 12;
const STATES = new Set(['off', 'emitting']);
const TYPES = new Set(['steam-puff', 'wake-trail']);

export async function loadCarrierEffects(descriptor, signal) {
  if (descriptor.kind !== CARRIER_EFFECTS_KIND || !REVIEWED_DIGESTS.has(descriptor.sha256)) {
    throw new Error('unreviewed-module');
  }
  const timeout = AbortSignal.timeout(5000);
  const source = await loadVerifiedAddonSource(descriptor, {
    maxBytes: MAX_BEHAVIOR_SOURCE_BYTES,
    fetchImpl: url => fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout }),
  });
  return createAddonBehaviorWorker(source);
}

const isPlain = value => Boolean(value) && Object.getPrototypeOf(value) === Object.prototype;
const finiteBetween = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const triple = value => Array.isArray(value) && value.length === 3
  && value.every(item => Number.isFinite(item) && Math.abs(item) <= 2000);

export function isCarrierEffectCommand(command) {
  if (!isPlain(command) || !STATES.has(command.state)) return false;
  if (!Array.isArray(command.effects) || command.effects.length > MAX_EMITTERS_PER_TICK) return false;
  return command.effects.every(effect => {
    if (!isPlain(effect) || !TYPES.has(effect.type)) return false;
    if (!triple(effect.localPosition) || !triple(effect.drift)) return false;
    if (!finiteBetween(effect.lifeSec, 0.05, MAX_LIFE_SEC)) return false;
    if (effect.type === 'steam-puff') {
      return Object.keys(effect).length === 6
        && finiteBetween(effect.radius, 0.1, 12)
        && finiteBetween(effect.opacity, 0, 1);
    }
    return Object.keys(effect).length === 7
      && finiteBetween(effect.width, 0.5, 80)
      && finiteBetween(effect.length, 0.5, 300)
      && finiteBetween(effect.opacity, 0, 1);
  });
}

export function mountCarrierEffects(root, deck) {
  const group = new Group();
  group.name = 'CarrierEffects';
  group.visible = true;
  root?.add(group);
  const live = [];
  let wake = null;

  const remove = emitter => {
    if (emitter === wake) {
      wake.mesh.material.map.dispose();
      wake = null;
    }
    emitter.mesh.removeFromParent();
    emitter.mesh.geometry.dispose();
    emitter.mesh.material.dispose();
  };
  const emit = (effect, elapsed) => {
    const steam = effect.type === 'steam-puff';
    let emitter = steam ? null : wake;
    if (!emitter) {
      if (live.length >= MAX_LIVE_EMITTERS) return;
      // The wake starts at UV y=0 on the stern and widens along local +Z.
      const geometry = steam ? new SphereGeometry(effect.radius, 8, 6)
        : new PlaneGeometry(1, 1).rotateX(-Math.PI / 2).rotateY(Math.PI).translate(0, 0, 0.5);
      const material = new MeshBasicMaterial({
        color: new Color(steam ? 0xdbe6ea : 0xe8f3f7),
        transparent: true,
        opacity: effect.opacity,
        depthWrite: false,
        depthTest: !steam,
        side: DoubleSide,
        ...(steam ? { blending: AdditiveBlending } : { map: createWakeTexture() }),
      });
      const mesh = new Mesh(geometry, material);
      mesh.renderOrder = steam ? 10 : 9;
      group.add(mesh);
      emitter = { mesh };
      live.push(emitter);
      if (!steam) wake = emitter;
    }
    emitter.effect = structuredClone(effect);
    emitter.elapsed = elapsed;
    if (!steam) {
      emitter.mesh.position.fromArray(effect.localPosition);
      emitter.mesh.scale.set(effect.width, 1, effect.length);
      emitter.mesh.rotation.y = Math.atan2(effect.drift[0], effect.drift[2]);
      emitter.mesh.material.opacity = effect.opacity;
    }
  };

  return {
    emit(command, elapsed) {
      if (!isCarrierEffectCommand(command)) throw new Error('invalid-effects-command');
      for (const effect of command.effects) emit(effect, elapsed);
    },
    update(elapsed) {
      for (let index = live.length - 1; index >= 0; index--) {
        const emitter = live[index];
        const age = Math.max(0, elapsed - emitter.elapsed);
        const life = age / emitter.effect.lifeSec;
        if (life >= 1) {
          remove(emitter);
          live.splice(index, 1);
          continue;
        }
        emitter.mesh.material.opacity = emitter.effect.opacity * (1 - life);
        if (emitter === wake) continue;
        const [x, y, z] = emitter.effect.localPosition;
        const [dx, dy, dz] = emitter.effect.drift;
        emitter.mesh.position.set(x + dx * age, y + dy * age, z + dz * age);
        emitter.mesh.material.opacity *= 1 - life;
        emitter.mesh.scale.setScalar(1 + life * 1.8);
      }
    },
    get count() { return live.length; },
    setVisible(visible) { if (group) group.visible = visible; },
    dispose() {
      for (const emitter of live) remove(emitter);
      live.length = 0;
      group?.removeFromParent();
    },
  };
}

export function createCarrierEffects(module, descriptor, seed, view, record) {
  let handle;
  let active = true;
  let ending = false;
  let state = 'off';
  let tick = 0;
  let elapsed = 0;
  let observation = { speedMps: 0, phase: 'approach' };
  const dispose = () => {
    if (!active) return;
    active = false;
    try { if (handle !== undefined) module.dispose(handle); } catch { /* teardown stays host-owned */ }
    view.dispose();
  };
  const fail = () => {
    record.events.push({ tick: tick + 1, type: 'failed' });
    dispose();
  };
  const apply = command => {
    if (command === null) return;
    if (!isCarrierEffectCommand(command)) throw new Error('invalid-effects-command');
    state = command.state;
    if (command.effects.length) {
      view.emit(command, elapsed);
      record.events.push({ tick, type: 'emit', count: command.effects.length, effects: structuredClone(command.effects) });
    }
  };
  try {
    handle = module.create({ kind: descriptor.kind, vesselId: descriptor.vesselId }, seed);
  } catch {
    fail();
  }
  return {
    async step(nextTick, snapshot) {
      if (!active || ending) return;
      tick = nextTick;
      elapsed = tick / 120;
      try {
        observation = { speedMps: snapshot.speedMps, phase: snapshot.recoveryPhase };
        const command = await module.step(handle, tick, observation);
        if (!active) return;
        apply(command);
        const guest = module.snapshot(handle);
        if (!isPlain(guest) || Object.keys(guest).length !== 2
          || !STATES.has(guest.state) || !Number.isSafeInteger(guest.tick)) {
          throw new Error('invalid-effects-snapshot');
        }
        const checkpoint = {
          tick, state, guest: { state: guest.state, tick: guest.tick },
          observation: { ...observation }, elapsed,
        };
        try {
          record.checkpoints.push(structuredClone(checkpoint));
        } catch {
          throw new Error('invalid-effects-checkpoint');
        }
      } catch {
        if (active) fail();
      }
    },
    async restore(checkpoint) {
      if (!active || ending) return;
      if (!Number.isSafeInteger(checkpoint?.tick) || checkpoint.tick < 0) return;
      tick = checkpoint.tick;
      try {
        if (!isPlain(checkpoint.guest) || !STATES.has(checkpoint.guest.state)
          || !Number.isSafeInteger(checkpoint.guest.tick)) throw new Error('invalid-effects-checkpoint');
        module.restore(handle, checkpoint.guest);
        if (!active) return;
        state = checkpoint.guest.state;
        observation = checkpoint.observation ?? { speedMps: 0, phase: 'approach' };
        elapsed = Number.isFinite(checkpoint.elapsed) ? checkpoint.elapsed : tick / 120;
      } catch {
        if (active) fail();
      }
    },
    async end(nextTick) {
      if (!active || ending) return;
      ending = true;
      try {
        const command = await module.event(handle, { type: 'mission-ended' });
        if (!active) return;
        tick = nextTick;
        apply(command);
        record.events.push({ tick, type: 'ended' });
      } catch {
        if (active) fail();
      }
      dispose();
    },
    update(elapsed) { if (active) view.update(elapsed); },
    dispose,
  };
}
