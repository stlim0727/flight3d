import { createAddonBehaviorVm } from './addonBehaviorVm.js';

let vm;
self.onmessage = async ({ data }) => {
  const { id, action } = data;
  try {
    let value;
    switch (action) {
      case 'create':
        vm = await createAddonBehaviorVm(data.source, data.descriptor, data.seed, data.options);
        break;
      case 'step':
        value = vm.step(data.tick, data.observation, data.options);
        break;
      case 'snapshot':
        value = vm.snapshot();
        break;
      case 'event':
        value = vm.event(data.event);
        break;
      case 'restore':
        vm.restore(data.checkpoint);
        break;
      case 'dispose':
        vm.dispose();
        vm = null;
        break;
      default:
        throw new Error('invalid-behavior-operation');
    }
    self.postMessage({ id, ok: true, value });
  } catch {
    self.postMessage({ id, ok: false });
  }
};
