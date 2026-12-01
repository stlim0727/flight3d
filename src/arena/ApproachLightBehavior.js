import { Mesh, MeshBasicMaterial, SphereGeometry } from 'three';
import { loadVerifiedAddonModule } from './addonMissionAdapterLoader.js';

const REVIEWED_DIGEST = '2c286bbed3f32b0647d49efadc5e0fe9f0379a5bfc55c5d4fa99119511b1c794';
const colors = new Map([['off', 0x222222], ['amber', 0xffb633], ['green', 0x40ff87]]);

export async function loadApproachLightBehavior(descriptor) {
  if (descriptor.sha256 !== REVIEWED_DIGEST) throw new Error('unreviewed-module');
  const module = await loadVerifiedAddonModule(descriptor, {
    fetchImpl: url => fetch(url, { signal: AbortSignal.timeout(5000) }),
  });
  for (const method of ['create', 'step', 'event', 'snapshot', 'restore', 'dispose']) {
    if (typeof module[method] !== 'function') throw new Error('invalid-behavior-abi');
  }
  return module;
}

export function mountApproachLight(root, deck) {
  if (!root) return { setState() {}, dispose() {} };
  const light = new Mesh(new SphereGeometry(1.1, 12, 8), new MeshBasicMaterial({ color: colors.get('off') }));
  light.name = 'CarrierApproachLight';
  light.position.set(-deck.widthM * 0.5 + 2, deck.heightM + 3, deck.lengthM * 0.5 - 4);
  root.add(light);
  return {
    setState(state) { light.material.color.setHex(colors.get(state)); },
    setVisible(visible) { light.visible = visible; },
    dispose() {
      light.removeFromParent();
      light.geometry.dispose();
      light.material.dispose();
    },
  };
}

export function createApproachLightBehavior(module, descriptor, seed, view, record) {
  let handle;
  let active = true;
  let state = 'off';
  let tick = 0;
  const dispose = () => {
    if (!active) return;
    active = false;
    try { if (handle !== undefined) module.dispose(handle); } catch { /* teardown stays host-owned */ }
    view.dispose();
  };
  const fail = () => {
    record.events.push({ tick, type: 'failed' });
    dispose();
  };
  const apply = command => {
    if (command === null) return;
    if (!command || Object.getPrototypeOf(command) !== Object.prototype
      || Object.keys(command).length !== 1 || !colors.has(command.state)) {
      throw new Error('invalid-light-command');
    }
    if (state === command.state) return;
    state = command.state;
    view.setState(state);
    record.events.push({ tick, type: 'state', state });
  };
  try {
    handle = module.create({ kind: descriptor.kind, vesselId: descriptor.vesselId }, seed);
  } catch {
    fail();
  }
  return {
    step(nextTick, snapshot) {
      if (!active) return;
      tick = nextTick;
      const { rangeToRampM, centerlineOffsetM, glideSlopeErrorDeg, weightOnWheels } = snapshot;
      try {
        apply(module.step(handle, tick, { rangeToRampM, centerlineOffsetM, glideSlopeErrorDeg, weightOnWheels }));
        const guest = module.snapshot(handle);
        if (!guest || Object.getPrototypeOf(guest) !== Object.prototype
          || Object.keys(guest).length !== 1 || !colors.has(guest.state)) throw new Error('invalid-light-snapshot');
        record.checkpoints.push({ tick, state, guest: { state: guest.state } });
      } catch {
        fail();
      }
    },
    restore(checkpoint) {
      if (!active) return;
      tick = checkpoint.tick;
      try {
        if (!colors.has(checkpoint.state) || !colors.has(checkpoint.guest?.state)) throw new Error('invalid-light-checkpoint');
        module.restore(handle, { state: checkpoint.guest.state });
        state = checkpoint.state;
        view.setState(state);
      } catch {
        fail();
      }
    },
    end(nextTick) {
      if (!active) return;
      tick = nextTick;
      try {
        apply(module.event(handle, { type: 'recovery-ended' }));
        record.events.push({ tick, type: 'ended' });
        dispose();
      } catch {
        fail();
      }
    },
    dispose,
  };
}
