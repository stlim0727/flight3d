import { createAddonBehaviorVm } from './addonBehaviorVm.js';

let vm;
self.onmessage = async ({ data }) => {
  const { id, action } = data;
  try {
    let value;
    switch (action) {
      case 'create':
        vm = await createAddonBehaviorVm(data.source, data.descriptor, data.seed);
        break;
      case 'step':
        value = vm.step(data.tick, data.observation);
        break;
      case 'restore':
        vm.restore(data.checkpoint);
        break;
      case 'event':
        value = vm.event(data.event);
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
