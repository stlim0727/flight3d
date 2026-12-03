import { Mesh, MeshBasicMaterial, SphereGeometry } from 'three';
import { isDeckStatusBoardState, mountCarrierDeckStatusBoard } from './CarrierDeckStatusBoard.js';
import { createAddonBehaviorWorker } from '../addons/runtime/addonBehaviorWorker.js';
import { MAX_BEHAVIOR_SOURCE_BYTES } from '../addons/runtime/behaviorLimits.js';
import { loadVerifiedAddonSource } from '../addons/runtime/loadVerifiedAddonSource.js';

export const DECK_STATUS_BOARD_KIND = 'carrier-deck-status-board';
const REVIEWED_DIGESTS = new Map([
  ['carrier-approach-light', '2c286bbed3f32b0647d49efadc5e0fe9f0379a5bfc55c5d4fa99119511b1c794'],
  [DECK_STATUS_BOARD_KIND, '8f1e014b44755e3f2fc852299ddfb5e516656042995b13f7e045387903155013'],
]);
const colors = new Map([['off', 0x222222], ['amber', 0xffb633], ['green', 0x40ff87]]);

export async function loadCarrierVisualBehavior(descriptor, signal) {
  if (!REVIEWED_DIGESTS.has(descriptor.kind) || descriptor.sha256 !== REVIEWED_DIGESTS.get(descriptor.kind)) throw new Error('unreviewed-module');
  const timeout = AbortSignal.timeout(5000);
  const source = await loadVerifiedAddonSource(descriptor, {
    maxBytes: MAX_BEHAVIOR_SOURCE_BYTES,
    fetchImpl: url => fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout }),
  });
  return createAddonBehaviorWorker(source);
}

export function isCarrierVisualState(kind, state) {
  return kind === DECK_STATUS_BOARD_KIND ? isDeckStatusBoardState(state) : colors.has(state);
}

export function mountCarrierVisualBehavior(root, deck, kind) {
  if (!root) return { setState() {}, setVisible() {}, dispose() {} };
  if (kind === DECK_STATUS_BOARD_KIND) return mountCarrierDeckStatusBoard(root, deck);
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

export function createCarrierVisualBehavior(module, descriptor, seed, view, record) {
  const validateState = state => isCarrierVisualState(descriptor.kind, state);
  let handle;
  let active = true;
  let ending = false;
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
      || Object.keys(command).length !== 1 || !validateState(command.state)) {
      throw new Error('invalid-visual-command');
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
    async step(nextTick, snapshot) {
      if (!active || ending) return;
      tick = nextTick;
      const { rangeToRampM, centerlineOffsetM, glideSlopeErrorDeg, weightOnWheels } = snapshot;
      try {
        const observation = descriptor.kind === DECK_STATUS_BOARD_KIND
          ? { phase: snapshot.recoveryPhase }
          : { rangeToRampM, centerlineOffsetM, glideSlopeErrorDeg, weightOnWheels };
        const command = await module.step(handle, tick, observation);
        if (!active) return;
        apply(command);
        const guest = module.snapshot(handle);
        if (!guest || Object.getPrototypeOf(guest) !== Object.prototype
          || Object.keys(guest).length !== 1 || !validateState(guest.state)) throw new Error('invalid-visual-snapshot');
        record.checkpoints.push({ tick, state, guest: { state: guest.state } });
      } catch {
        if (active) fail();
      }
    },
    async restore(checkpoint) {
      if (!active || ending) return;
      tick = checkpoint.tick;
      try {
        if (!validateState(checkpoint.state) || !validateState(checkpoint.guest?.state)) throw new Error('invalid-visual-checkpoint');
        await module.restore(handle, { state: checkpoint.guest.state });
        if (!active) return;
        state = checkpoint.state;
        view.setState(state);
      } catch {
        if (active) fail();
      }
    },
    async end(nextTick) {
      if (!active || ending) return;
      ending = true;
      try {
        const command = await module.event(handle, { type: 'recovery-ended' });
        if (!active) return;
        tick = nextTick;
        apply(command);
        record.events.push({ tick, type: 'ended' });
        dispose();
      } catch {
        if (active) fail();
      }
    },
    dispose,
  };
}
