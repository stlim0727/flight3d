import { createAddonBehaviorVm, GUEST_INIT_DEADLINE_MS } from './addonBehaviorVm.js';

const sessions = new Map();
self.onmessage = async ({ data }) => {
  const { id, action, session = 0 } = data;
  // A port can close while its VM is still initializing. Remove it before
  // awaiting anything so later requests cannot reach the released runtime.
  if (action === 'release') {
    const ready = sessions.get(session);
    sessions.delete(session);
    try { (await ready)?.dispose(); } catch { /* the port is already closed */ }
    return;
  }
  try {
    let value;
    if (action === 'create') {
      if (sessions.has(session)) throw new Error('duplicate-behavior-session');
      const ready = createAddonBehaviorVm(data.source, data.descriptor, data.seed, {
        initDeadlineMs: GUEST_INIT_DEADLINE_MS,
        ...data.options,
      });
      sessions.set(session, ready);
      await ready;
    } else {
      const vm = await sessions.get(session);
      if (!vm) throw new Error('missing-behavior-session');
      if (action === 'dispose') sessions.delete(session);
      value = run(vm, action, data);
    }
    self.postMessage({ id, session, ok: true, value });
  } catch {
    self.postMessage({ id, session, ok: false });
  }
};

function run(vm, action, data) {
  switch (action) {
    case 'step': return vm.step(data.tick, data.observation, data.options);
    case 'snapshot': return vm.snapshot();
    case 'event': return vm.event(data.event);
    case 'restore': return vm.restore(data.checkpoint);
    case 'dispose': return vm.dispose();
    default: throw new Error('invalid-behavior-operation');
  }
}
