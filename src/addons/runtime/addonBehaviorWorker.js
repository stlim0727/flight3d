import { MAX_BEHAVIOR_MESSAGE_BYTES, MAX_BEHAVIOR_SOURCE_BYTES } from './behaviorLimits.js';

const START_TIMEOUT_MS = 5000;
const STEP_TIMEOUT_MS = 250;

const createDedicatedWorker = () => new Worker(new URL('./addonBehavior.worker.js', import.meta.url), { type: 'module' });

export function createAddonBehaviorWorker(source, {
  createWorker = createDedicatedWorker,
  maxSourceBytes,
  maxMessageBytes,
} = {}) {
  const hasCustomSource = maxSourceBytes !== undefined && maxSourceBytes !== MAX_BEHAVIOR_SOURCE_BYTES;
  const hasCustomMessage = maxMessageBytes !== undefined && maxMessageBytes !== MAX_BEHAVIOR_MESSAGE_BYTES;
  const vmOptions = (hasCustomSource || hasCustomMessage)
    ? {
      ...(hasCustomSource ? { maxSourceBytes } : {}),
      ...(hasCustomMessage ? { maxMessageBytes } : {}),
    }
    : undefined;
  return {
    create(descriptor, seed) {
      const worker = createWorker();
      let pending;
      let inFlight;
      let closed = false;
      let nextId = 0;
      const close = error => {
        if (closed) return;
        closed = true;
        worker.terminate();
        if (pending) {
          clearTimeout(pending.timer);
          pending.reject(error);
          pending = null;
        }
      };
      worker.onmessage = ({ data }) => {
        if (!pending || pending.id !== data?.id) return;
        const { resolve, reject, timer } = pending;
        pending = null;
        clearTimeout(timer);
        if (data.ok === true) resolve(data.value);
        else reject(new Error('behavior-worker-failed'));
      };
      worker.onerror = () => close(new Error('behavior-worker-error'));
      worker.onmessageerror = () => close(new Error('behavior-worker-message-error'));
      const request = (action, params, timeout = STEP_TIMEOUT_MS) => {
        if (closed || pending) return Promise.reject(new Error('behavior-worker-unavailable'));
        inFlight = new Promise((resolve, reject) => {
          const id = ++nextId;
          const timer = setTimeout(() => close(new Error('behavior-worker-timeout')), timeout);
          pending = { id, resolve, reject, timer };
          try {
            worker.postMessage({ id, action, ...params });
          } catch (error) {
            close(error);
          }
        });
        return inFlight;
      };
      const ready = request('create', {
        source,
        descriptor,
        seed,
        ...(vmOptions ? { options: vmOptions } : {}),
      }, START_TIMEOUT_MS);
      // A cancelled flight may dispose the worker before its first tick.
      void ready.catch(() => {});
      return {
        ready,
        request,
        async dispatchEvent(event) {
          if (pending) await inFlight;
          return request('event', { event });
        },
        checkpoint: null,
        dispose() {
          if (pending || closed) {
            close(new Error('behavior-worker-disposed'));
          } else {
            void request('dispose').catch(() => {}).finally(() => close(new Error('behavior-worker-disposed')));
          }
        },
      };
    },
    /** Pass `{ checkpoint: false }` to skip serializing state on this step. */
    async step(handle, tick, observation, { checkpoint: wantCheckpoint = true } = {}) {
      await handle.ready;
      const { command, checkpoint } = await handle.request('step', {
        tick,
        observation,
        ...(wantCheckpoint ? {} : { options: { checkpoint: false } }),
      });
      if (wantCheckpoint) handle.checkpoint = checkpoint;
      return command;
    },
    /** Serialize current guest state on demand. */
    async takeSnapshot(handle) {
      await handle.ready;
      handle.checkpoint = await handle.request('snapshot');
      return handle.checkpoint;
    },
    snapshot(handle) { return handle.checkpoint; },
    async restore(handle, checkpoint) {
      await handle.ready;
      await handle.request('restore', { checkpoint });
      handle.checkpoint = checkpoint;
    },
    async event(handle, event) {
      await handle.ready;
      return handle.dispatchEvent(event);
    },
    dispose(handle) { handle.dispose(); },
  };
}

/** One physical Worker for a scenario, with one transport port per guest VM. */
export function createAddonBehaviorWorkerPool(createWorker = createDedicatedWorker) {
  let worker;
  let nextSession = 0;
  const ports = new Map();

  function dispose() {
    const current = worker;
    worker = null;
    const openPorts = [...ports.values()];
    ports.clear();
    current?.terminate();
    for (const port of openPorts) port.onerror?.();
  }

  function openPort() {
    if (!worker) {
      const current = createWorker();
      worker = current;
      current.onmessage = ({ data }) => {
        if (worker === current) ports.get(data?.session)?.onmessage?.({ data });
      };
      current.onerror = current.onmessageerror = () => {
        if (worker === current) dispose();
      };
    }
    const current = worker;
    const session = ++nextSession;
    const port = {
      postMessage(message) {
        if (ports.get(session) !== port) throw new Error('behavior-worker-unavailable');
        current.postMessage({ ...message, session });
      },
      terminate() {
        if (!ports.delete(session)) return;
        try { current.postMessage({ action: 'release', session }); } catch { dispose(); }
      },
    };
    ports.set(session, port);
    return port;
  }

  return { openPort, dispose };
}
