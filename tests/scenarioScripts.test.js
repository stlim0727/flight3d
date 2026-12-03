import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createNodeAddonWorker } from './helpers/nodeAddonWorker.js';
import { createAddonBehaviorWorker, createAddonBehaviorWorkerPool } from '../src/addons/runtime/addonBehaviorWorker.js';
import {
  MAX_SCENARIO_SCRIPT_MESSAGE_BYTES,
  buildScriptObservation,
  createScenarioScriptHost,
  loadScenarioScript,
  validateScenarioScripts,
  validateScriptCommand,
} from '../src/addons/scenarioScripts.js';

const sha256 = text => createHash('sha256').update(text).digest('hex');
const guest = (stepBody, extra = '') => `
  export function create(_, seed) { return { n: seed }; }
  export function event() { return null; }
  export function step(handle, tick, obs) { ${stepBody} }
  export function snapshot(handle) { return { n: handle.n }; }
  export function restore(handle, state) { handle.n = state.n; }
  export function dispose() {}
  ${extra}
`;
const descriptor = (source, capabilities = ['world.clock', 'flightUi.panel.set']) => ({
  id: 'demo', kind: 'scenario-script', abiVersion: 1,
  url: 'https://example.test/demo.mjs', sha256: sha256(source), capabilities,
});

test('manifest validation rejects unknown capabilities, duplicates and bad pins', () => {
  const ok = descriptor('x');
  assert.deepEqual(validateScenarioScripts([ok]), []);
  assert.equal(validateScenarioScripts([{ ...ok, capabilities: ['fs.read'] }]).length, 1);
  assert.equal(validateScenarioScripts([{ ...ok, url: 'http://x' }]).length, 1);
  assert.equal(validateScenarioScripts([ok, ok]).length, 1);
  assert.equal(validateScenarioScripts([]).length, 1);
});

test('command validation is deny-by-default', () => {
  const caps = ['world.clock'];
  assert.equal(validateScriptCommand({ spawn: {} }, caps).ok, false);
  assert.equal(validateScriptCommand({ panel: { title: 'x' } }, caps).ok, false);
  assert.equal(validateScriptCommand({ panel: { title: 'x' } }, ['flightUi.panel.set']).ok, true);
  assert.equal(validateScriptCommand({ panel: { title: 'x', actions: [{ id: 'a', label: 'A' }] } }, ['flightUi.panel.set']).ok, false);
  assert.equal(validateScriptCommand(null, caps).ok, true);
});

test('observations only contain granted channels and bounded tracks', () => {
  const sim = {
    position: { x: 0, y: 100, z: 0 },
    linearVelocity: { length: () => 50 },
    missileCombat: {
      targets: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, alive: true, position: { x: i * 10, y: 1, z: 0 } })),
    },
    addonVessels: { vessels: [{ id: 'cv', position: { x: 5, y: 0, z: 5 }, headingDeg: 90, speedMps: 10.28888 }] },
  };
  const none = buildScriptObservation(sim, ['world.clock'], { tick: 3, elapsedSec: 1 });
  assert.deepEqual(Object.keys(none), ['clock']);
  const all = buildScriptObservation(sim, ['world.aircraft', 'world.vessels', 'world.player'], {});
  assert.equal(all.aircraft.length, 8);
  assert.equal(all.aircraft[0].id, 't0');
  assert.equal(all.vessels[0].id, 'cv');
  assert.equal(all.vessels[0].x, 5);
  assert.equal(all.vessels[0].speedKnots, 20);
  assert.equal(all.player.speedMps, 50);
  assert.equal(all.clock, undefined);
});

test('loader verifies the digest; no central approval is needed', async () => {
  const source = guest('return { panel: { title: "hi" } };');
  const d = descriptor(source);
  const module = await loadScenarioScript(d, {
    fetchImpl: async () => new Response(source),
    createWorker: createNodeAddonWorker,
  });
  const commands = [];
  const host = createScenarioScriptHost(module, d, { onCommand: c => commands.push(c) });
  try {
    await host.step(0, { clock: {} });
    assert.equal(commands[0].panel.title, 'hi');
    assert.deepEqual(await host.checkpoint(), { n: 1 });
  } finally {
    host.dispose();
  }
  await assert.rejects(loadScenarioScript({ ...d, sha256: sha256('other') }, {
    fetchImpl: async () => new Response(source),
    createWorker: createNodeAddonWorker,
  }), /checksum/);
});

test('steps skip serializing a checkpoint unless asked', async () => {
  const module = createAddonBehaviorWorker(guest('handle.n += 1; return null;'), { createWorker: createNodeAddonWorker });
  const handle = module.create({}, 0);
  try {
    await module.step(handle, 0, {}, { checkpoint: false });
    assert.equal(module.snapshot(handle), null);
    assert.deepEqual(await module.takeSnapshot(handle), { n: 1 });
  } finally {
    module.dispose(handle);
  }
});

test('invalid command or repeated faults disable the script', async () => {
  const bad = guest('return { spawn: 1 };');
  let disabled;
  let module = createAddonBehaviorWorker(bad, { createWorker: createNodeAddonWorker });
  let host = createScenarioScriptHost(module, descriptor(bad), { onDisabled: e => { disabled = e; } });
  await host.step(0, {});
  assert.match(disabled.message, /disallowed script command/);
  assert.equal(host.isActive(), false);

  const faulty = guest('throw new Error("boom");');
  disabled = null;
  module = createAddonBehaviorWorker(faulty, { createWorker: createNodeAddonWorker });
  host = createScenarioScriptHost(module, descriptor(faulty), { maxFaults: 1, onDisabled: e => { disabled = e; } });
  await host.step(0, {});
  assert.ok(disabled);
  assert.equal(host.isActive(), false);
});

test('infinite loops are interrupted and larger payloads fit the script message cap', async () => {
  const loop = guest('while (true) {}');
  let module = createAddonBehaviorWorker(loop, { createWorker: createNodeAddonWorker });
  let disabled;
  let host = createScenarioScriptHost(module, descriptor(loop), { maxFaults: 1, onDisabled: e => { disabled = e; } });
  await host.step(0, {});
  assert.ok(disabled);

  const echo = guest('return { panel: { title: "n=" + obs.list.length } };');
  module = createAddonBehaviorWorker(echo, {
    createWorker: createNodeAddonWorker, maxMessageBytes: MAX_SCENARIO_SCRIPT_MESSAGE_BYTES,
  });
  const commands = [];
  host = createScenarioScriptHost(module, descriptor(echo), { onCommand: c => commands.push(c) });
  try {
    await host.step(0, { list: Array.from({ length: 400 }, (_, i) => i) });
    assert.equal(commands[0].panel.title, 'n=400');
  } finally {
    host.dispose();
  }
});

test('on-demand checkpoint issued during a step waits instead of racing the Worker', async () => {
  const source = guest('handle.n += 1; return null;');
  const module = createAddonBehaviorWorker(source, { createWorker: createNodeAddonWorker });
  const host = createScenarioScriptHost(module, descriptor(source));
  try {
    const stepped = host.step(0, {});
    const checkpoint = host.checkpoint();
    assert.deepEqual(await checkpoint, { n: 2 });
    await stepped;
  } finally {
    host.dispose();
  }
});

test('scenario scripts share a Worker while faults, state and disposal stay isolated', async t => {
  let workers = 0;
  const pool = createAddonBehaviorWorkerPool(() => {
    workers++;
    return createNodeAddonWorker();
  });
  t.after(pool.dispose);
  const source = guest('handle.n += 1; return null;');
  const faulty = guest('while (true) {}');
  const create = (code, seed) => createScenarioScriptHost(
    createAddonBehaviorWorker(code, { createWorker: pool.openPort }),
    descriptor(code),
    { seed, maxFaults: 1 },
  );

  const first = create(source, 1);
  const second = create(source, 10);
  const cancelled = create(source, 100);
  cancelled.dispose();
  await Promise.all([first.step(0, {}), second.step(0, {})]);
  assert.deepEqual(await first.checkpoint(), { n: 2 });
  assert.deepEqual(await second.checkpoint(), { n: 11 });

  first.dispose();
  const looping = create(faulty, 0);
  await Promise.all([looping.step(12, {}), second.step(12, {})]);
  assert.equal(looping.isActive(), false);
  assert.deepEqual(await second.checkpoint(), { n: 12 });
  assert.equal(workers, 1);
});
