import assert from 'node:assert/strict';
import test from 'node:test';
import { createExtensionRegistry } from '../src/core/ExtensionRegistry.js';
import { createAircraftFactoryRegistry } from '../src/core/aircraftFactoryRegistry.js';
import {
  buildUnifiedScenarioList,
  isScenarioCompatible,
} from '../src/core/unifiedScenarios.js';
import {
  adaptLegacyWorld,
  createWorldProvider,
  validateWorldProvider,
} from '../src/core/WorldProvider.js';
import { createCommandBus } from '../src/core/CommandBus.js';
import { createUiSlotRegistry } from '../src/ui/UiSlotRegistry.js';
import {
  PROTOCOL_VERSION,
  canonicalWorldManifest,
  compatibilityFailure,
  computeWorldHash,
} from '../src/multiplayer/compatibility.js';

test('ExtensionRegistry returns canonical sorted order and cleans up by owner', () => {
  const reg = createExtensionRegistry();
  reg.register('aircraft', { id: 'Z99', capabilities: ['fighter', 'missiles', 'fighter'] }, { owner: 'pack-a' });
  reg.register('aircraft', { id: 'A10', capabilities: ['guns'] }, { owner: 'core' });
  reg.register('uiSlots', { id: 'hud.extra' }, { owner: 'pack-a' });

  assert.deepEqual(reg.list('aircraft').map(e => e.id), ['A10', 'Z99']);
  assert.deepEqual(reg.get('aircraft', 'Z99').capabilities, ['fighter', 'missiles']);
  assert.equal(reg.hasCapability('aircraft', 'Z99', 'missiles'), true);
  assert.equal(reg.hasCapability('aircraft', 'A10', 'missiles'), false);
  assert.deepEqual(reg.simulationEntries().map(e => e.id), ['A10', 'Z99']);

  assert.throws(() => reg.register('aircraft', { id: 'A10' }), /Duplicate/);
  assert.equal(reg.unregisterByOwner('pack-a'), 2);
  assert.equal(reg.has('aircraft', 'Z99'), false);
  assert.equal(reg.has('uiSlots', 'hud.extra'), false);
  assert.equal(reg.has('aircraft', 'A10'), true);
});

test('aircraftFactoryRegistry dispatches factories and capability checks', () => {
  const calls = [];
  const registry = createAircraftFactoryRegistry({
    factories: {
      B738: ctx => { calls.push(['B738', ctx.tag]); return { kind: 'b738' }; },
      F16: () => { calls.push(['F16']); return { kind: 'f16' }; },
    },
  });

  assert.equal(registry.hasCapability('F16', 'missiles'), true);
  assert.equal(registry.hasCapability('F16', 'guns'), true);
  assert.equal(registry.hasCapability('MD500', 'rotorcraft'), true);
  assert.equal(registry.hasCapability('B738', 'custom-livery'), true);
  assert.equal(registry.hasCapability('C172', 'missiles'), false);

  assert.deepEqual(registry.createModel('F16'), { kind: 'f16' });
  assert.deepEqual(registry.createModel('UNKNOWN', { tag: 'fb' }), { kind: 'b738' });
  assert.deepEqual(calls, [['F16'], ['B738', 'fb']]);
});

test('unifiedScenarios normalizes spawn, dev, and addon entries and checks compatibility', () => {
  const list = buildUnifiedScenarioList({
    spawnScenarios: {
      runway: { airports: ['incheon', 'coastal'], labelKeys: { coastal: 'rwy' } },
      bridge: { airports: ['neon'], aircraft: 'C172' },
    },
    devScenarios: {
      shadow: { airports: ['coastal'], aircraft: ['B738', 'C172'], kind: 'visual' },
    },
    addonScenarios: [
      {
        id: 'org/scenario/intercept',
        compatibility: { regions: ['incheon'], requiredCapabilities: ['missiles'] },
      },
    ],
  });

  assert.deepEqual(list.map(s => s.id), ['bridge', 'dev:shadow', 'org/scenario/intercept', 'runway']);
  const intercept = list.find(s => s.id === 'org/scenario/intercept');
  assert.equal(isScenarioCompatible(intercept, { region: 'incheon', capabilities: ['missiles'] }), true);
  assert.equal(isScenarioCompatible(intercept, { region: 'incheon', capabilities: ['piston'] }), false);
  assert.equal(isScenarioCompatible(intercept, { region: 'coastal', capabilities: ['missiles'] }), false);
});

test('WorldProvider validates required methods and adapts legacy terrain/airport pairs', () => {
  assert.equal(validateWorldProvider({ id: 'bad' }).ok, false);
  let disposed = false;
  const world = adaptLegacyWorld({
    id: 'coastal',
    terrain: { getHeight: (x, z) => x + z, getWaterLevel: () => -2, dispose: () => { disposed = true; } },
    airport: { runways: [{ id: '09L' }] },
  });
  assert.equal(world.getTerrainHeight(3, 4), 7);
  assert.equal(world.getWaterLevel(0, 0), -2);
  assert.deepEqual(world.getRunways(), [{ id: '09L' }]);
  assert.equal(world.windField, null);
  world.dispose();
  assert.equal(disposed, true);
});

test('CommandBus executes commands, isolates errors, and supports owner cleanup', () => {
  const errors = [];
  const events = [];
  const bus = createCommandBus({ onError: (id, err) => errors.push([id, err.message]) });
  bus.subscribe(evt => events.push(evt));
  bus.register('gear.toggle', p => !p, { owner: 'core' });
  bus.register('addon.boom', () => { throw new Error('boom'); }, { owner: 'addon-x' });

  assert.deepEqual(bus.execute('gear.toggle', false), { ok: true, value: true });
  assert.equal(bus.execute('addon.boom').ok, false);
  assert.equal(bus.execute('missing.cmd').error, 'unknown-command');
  assert.deepEqual(errors, [['addon.boom', 'boom']]);
  assert.equal(events.length, 2);
  assert.equal(bus.unregisterByOwner('addon-x'), 1);
  assert.deepEqual(bus.list(), ['gear.toggle']);
});

test('UiSlotRegistry orders essential/priority deterministically and isolates failing predicates', () => {
  const slots = createUiSlotRegistry();
  slots.register({ id: 'low', slot: 'hud.topRight', priority: 1 });
  slots.register({ id: 'high', slot: 'hud.topRight', priority: 10 });
  slots.register({ id: 'banner', slot: 'hud.topRight', essential: true, priority: 0 });
  slots.register({ id: 'broken', slot: 'hud.topRight', when: () => { throw new Error('fail'); } });
  slots.register({ id: 'fighterOnly', slot: 'hud.topRight', priority: 5, when: ctx => ctx.isFighter });

  assert.deepEqual(slots.resolve('hud.topRight', { isFighter: false }).map(c => c.id), ['banner', 'high', 'low']);
  assert.deepEqual(slots.resolve('hud.topRight', { isFighter: true }).map(c => c.id), ['banner', 'high', 'fighterOnly', 'low']);
});

test('compatibility worldHash ignores UI/cosmetic entries and stays backward compatible', async () => {
  const a = [
    { domain: 'aircraft', id: 'B738', version: '1.0.0', scope: 'simulation' },
    { domain: 'uiSlots', id: 'hud.theme', version: '2.0.0', scope: 'ui' },
  ];
  const b = [
    { domain: 'aircraft', id: 'B738', version: '1.0.0', scope: 'simulation' },
    { domain: 'aircraft', id: 'livery-x', version: '1.0.0', scope: 'cosmetic' },
  ];
  assert.deepEqual(canonicalWorldManifest(a), canonicalWorldManifest(b));
  const hashA = await computeWorldHash(a);
  const hashB = await computeWorldHash(b);
  assert.equal(hashA, hashB);

  assert.equal(compatibilityFailure({ version: PROTOCOL_VERSION }), null);
  assert.equal(compatibilityFailure({ version: PROTOCOL_VERSION }, { flight: 1, worldHash: hashA }), 'world-hash');
  assert.equal(compatibilityFailure({ version: PROTOCOL_VERSION, contract: { flight: 1, worldHash: hashA } }, { flight: 1, worldHash: hashA }), null);
  assert.equal(compatibilityFailure({ version: PROTOCOL_VERSION, contract: { flight: 1, worldHash: 'not-a-hash' } }, { flight: 1, worldHash: hashA }), 'malformed-contract');
});
