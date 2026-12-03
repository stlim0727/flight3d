import { Worker as NodeWorker } from 'node:worker_threads';

export function createNodeAddonWorker() {
  const url = new URL('../../src/addons/runtime/addonBehavior.worker.js', import.meta.url).href;
  const node = new NodeWorker(`
    const { parentPort } = require('node:worker_threads');
    global.self = { postMessage: data => parentPort.postMessage(data) };
    import(${JSON.stringify(url)}).then(() => {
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
