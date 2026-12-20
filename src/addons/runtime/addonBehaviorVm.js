import releaseSync from '@jitl/quickjs-wasmfile-release-sync';
import { memoizePromiseFactory, newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';

import { MAX_BEHAVIOR_SOURCE_BYTES, MAX_BEHAVIOR_MESSAGE_BYTES } from './behaviorLimits.js';
const getQuickJS = memoizePromiseFactory(() => newQuickJSWASMModuleFromVariant(releaseSync));
const GUEST_DEADLINE_MS = 25;
// Off-thread (worker) cold module evaluation and create() run once per VM; keep the
// default at GUEST_DEADLINE_MS so synchronous UI-thread callers cannot stall frames.
export const GUEST_INIT_DEADLINE_MS = 250;
const encoder = new TextEncoder();

export async function createAddonBehaviorVm(source, descriptor, seed, options) {
  const instantiate = await prepareAddonBehaviorVm(source, options);
  return instantiate(descriptor, seed);
}

export async function prepareAddonBehaviorVm(source, options) {
  const QuickJS = await getQuickJS();
  return (descriptor, seed) => instantiateAddonBehaviorVm(QuickJS, source, descriptor, seed, options);
}

function instantiateAddonBehaviorVm(QuickJS, source, descriptor, seed, {
  maxSourceBytes = MAX_BEHAVIOR_SOURCE_BYTES,
  maxMessageBytes = MAX_BEHAVIOR_MESSAGE_BYTES,
  initDeadlineMs = GUEST_DEADLINE_MS,
} = {}) {
  if (typeof source !== 'string' || encoder.encode(source).length > maxSourceBytes) {
    throw new Error('behavior-source-size');
  }
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(4 * 1024 * 1024);
  runtime.setMaxStackSize(256 * 1024);
  let deadline = 0;
  runtime.setInterruptHandler(() => performance.now() >= deadline);
  const context = runtime.newContext();
  const handles = [];
  const own = handle => { handles.push(handle); return handle; };
  const dispose = () => {
    for (const handle of handles.reverse()) handle.dispose();
    context.dispose();
    runtime.dispose();
  };
  let budgetMs = initDeadlineMs;
  const run = action => {
    deadline = performance.now() + budgetMs;
    const result = action();
    if (result.error) {
      result.error.dispose();
      throw new Error('behavior-guest-error');
    }
    return result.value;
  };
  const evaluate = (code, name, options) => run(() => context.evalCode(code, name, options));
  const call = (fn, args) => run(() => context.callFunction(fn, context.undefined, args));

  try {
    // Capture serialization before the module initializes. Guests can use the
    // supplied seed and keep their random state in their own checkpoints.
    const parse = own(evaluate('JSON.parse'));
    const stringify = own(evaluate('JSON.stringify'));
    evaluate(`
      Object.defineProperty(Math, 'random', { value: undefined, writable: false, configurable: false });
      Object.defineProperty(globalThis, 'Date', { value: undefined, writable: false, configurable: false });
    `).dispose();
    const namespace = own(evaluate(source, 'behavior.mjs', { type: 'module' }));
    const methods = new Map();
    for (const name of ['create', 'step', 'event', 'snapshot', 'restore', 'dispose']) {
      const method = own(context.getProp(namespace, name));
      if (context.typeof(method) !== 'function') throw new Error('invalid-behavior-abi');
      methods.set(name, method);
    }
    const invoke = (name, args) => call(methods.get(name), args);
    const input = value => {
      const json = JSON.stringify(value);
      if (encoder.encode(json).length > maxMessageBytes) throw new Error('behavior-input-size');
      const text = context.newString(json);
      try { return call(parse, [text]); } finally { text.dispose(); }
    };
    const withInput = (value, fn) => {
      const data = input(value);
      try { return fn(data); } finally { data.dispose(); }
    };
    const output = result => {
      let serialized;
      try {
        serialized = call(stringify, [result]);
        if (context.typeof(serialized) !== 'string') throw new Error('invalid-behavior-output');
        const json = context.getString(serialized);
        if (encoder.encode(json).length > maxMessageBytes) throw new Error('behavior-output-size');
        return JSON.parse(json);
      } finally {
        serialized?.dispose();
        result.dispose();
      }
    };
    const handle = own(withInput(descriptor, data => withInput(seed, value => invoke('create', [data, value]))));
    budgetMs = GUEST_DEADLINE_MS;
    return {
      step(tick, observation, { checkpoint = true } = {}) {
        return withInput(tick, tickHandle => withInput(observation, sample => {
          const command = output(invoke('step', [handle, tickHandle, sample]));
          return { command, checkpoint: checkpoint ? output(invoke('snapshot', [handle])) : null };
        }));
      },
      snapshot() {
        return output(invoke('snapshot', [handle]));
      },
      restore(checkpoint) {
        withInput(checkpoint, data => invoke('restore', [handle, data]).dispose());
      },
      event(event) {
        return withInput(event, data => output(invoke('event', [handle, data])));
      },
      dispose() {
        try {
          invoke('dispose', [handle]).dispose();
        } finally {
          dispose();
        }
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
