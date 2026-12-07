import { Worker as NodeWorker } from 'node:worker_threads';

export { DEFAULT_EXCLUSIVE_PACKS } from '../addons/packRegistry.js';
export {
  createScenarioFlightUiController,
  loadScenarioFlightUiController,
} from '../addons/ScenarioFlightUiController.js';
export { FlightUiPlanner } from '../ui/FlightUiPlanner.js';
export { getLanguage, setLanguage } from '../i18n/index.js';

export const ADDON_BEHAVIOR_WORKER_URL = new URL(
  '../addons/runtime/addonBehavior.worker.js',
  import.meta.url,
);

export function createNodeAddonWorker() {
  const workerUrl = ADDON_BEHAVIOR_WORKER_URL.href;
  const node = new NodeWorker(`
    const { parentPort } = require('node:worker_threads');
    global.self = { postMessage: data => parentPort.postMessage(data) };
    import(${JSON.stringify(workerUrl)}).then(() => {
      parentPort.on('message', data => self.onmessage({ data }));
    });
  `, { eval: true });
  const worker = {
    postMessage: message => node.postMessage(message),
    terminate: () => node.terminate(),
  };
  node.on('message', data => worker.onmessage?.({ data }));
  node.on('error', error => worker.onerror?.(error));
  return worker;
}
