import assert from 'node:assert/strict';
import test from 'node:test';
import { createSimulatorKernel } from '../src/core/createSimulatorKernel.js';

test('createSimulatorKernel shares one ExtensionRegistry across aircraft, scenarios, commands, and worldHash', async () => {
  const switched = [];
  const kernel = createSimulatorKernel({
    aircraftFactories: {
      F16: () => ({ id: 'F16-instance' }),
      B738: () => ({ id: 'B738-instance' }),
    },
    spawnScenarios: {
      runway: { airports: ['coastal', 'incheon'], labelKeys: { coastal: 'rwy' } },
    },
    devScenarios: {
      shadow: { airports: ['coastal'], aircraft: ['B738'], kind: 'visual' },
    },
  });

  // Aircraft dispatch shares the kernel registry.
  assert.equal(kernel.aircraft.hasCapability('F16', 'missiles'), true);
  assert.deepEqual(kernel.aircraft.createModel('F16'), { id: 'F16-instance' });

  // Registering an addon scenario exposes it via getUnifiedScenarios & findCompatibleScenarios.
  kernel.extensions.register('scenarios', {
    id: 'org/scenario/intercept',
    source: 'addon',
    compatibility: { regions: ['incheon'], requiredCapabilities: ['missiles'] },
  }, { owner: 'pack-1' });

  assert.deepEqual(
    kernel.getUnifiedScenarios().map(s => s.id),
    ['dev:shadow', 'org/scenario/intercept', 'runway'],
  );
  assert.deepEqual(
    kernel.findCompatibleScenarios({ region: 'incheon', capabilities: ['missiles'] }).map(s => s.id),
    ['org/scenario/intercept', 'runway'],
  );

  // Core commands dispatch cleanly and UI slot entries don't mutate worldHash.
  kernel.registerCoreCommands({
    'sim.switchAircraft': id => { switched.push(id); return id; },
  });
  assert.deepEqual(kernel.commands.execute('sim.switchAircraft', 'F16'), { ok: true, value: 'F16' });
  assert.deepEqual(switched, ['F16']);

  const hashBeforeUi = await kernel.getWorldHash();
  kernel.extensions.register('uiSlots', { id: 'hud.custom', scope: 'ui' }, { owner: 'theme-1' });
  const hashAfterUi = await kernel.getWorldHash();
  assert.equal(typeof hashBeforeUi, 'string');
  assert.equal(hashBeforeUi.length, 64);
  assert.equal(hashBeforeUi, hashAfterUi);

  // Active world adapter wraps legacy terrain/airport safely.
  const world = kernel.adaptActiveWorld({
    id: 'incheon',
    terrain: { getHeight: () => 12, getWaterLevel: () => 0 },
    airport: { runways: [{ id: '15R' }] },
  });
  assert.equal(world.getTerrainHeight(0, 0), 12);
  assert.deepEqual(world.getRunways(), [{ id: '15R' }]);
});
