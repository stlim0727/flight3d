import assert from 'node:assert/strict';
import test from 'node:test';
import { createSimulatorKernel } from '../src/core/createSimulatorKernel.js';

test('syncAddonAircraft activates and clears worldHash cleanly across pack switches', async () => {
  const kernel = createSimulatorKernel();

  const vanilla = await kernel.getSessionContract({ onlyWhenAddonsActive: true });
  assert.deepEqual(vanilla, { flight: 1 });

  // Activate an addon aircraft pack.
  assert.equal(kernel.syncAddonAircraft([
    { id: 'org/aircraft/a320', version: '1.0.0', capabilities: ['airliner'] },
  ]), 1);
  assert.equal(kernel.aircraft.hasCapability('org/aircraft/a320', 'airliner'), true);
  const activeA = await kernel.getSessionContract({ onlyWhenAddonsActive: true });
  assert.equal(typeof activeA.worldHash, 'string');
  assert.equal(activeA.worldHash.length, 64);

  // Switch to a different addon pack version -> hash changes, old aircraft removed.
  kernel.syncAddonAircraft([
    { id: 'org/aircraft/a320', version: '1.1.0', capabilities: ['airliner', 'sharklets'] },
  ]);
  const activeB = await kernel.getSessionContract({ onlyWhenAddonsActive: true });
  assert.notEqual(activeB.worldHash, activeA.worldHash);
  assert.equal(kernel.aircraft.hasCapability('org/aircraft/a320', 'sharklets'), true);

  // Unload all addon packs -> back to vanilla compatibility (no worldHash).
  assert.equal(kernel.syncAddonAircraft([]), 0);
  const unloaded = await kernel.getSessionContract({ onlyWhenAddonsActive: true });
  assert.deepEqual(unloaded, { flight: 1 });
  assert.equal(kernel.extensions.has('aircraft', 'org/aircraft/a320'), false);
  // Built-in core aircraft remain untouched.
  assert.equal(kernel.extensions.has('aircraft', 'B738'), true);
});

test('syncAddonPack registers scenario and region packs into unified scenarios and worldHash', async () => {
  const kernel = createSimulatorKernel({
    spawnScenarios: { runway: { airports: ['coastal'] } },
  });

  assert.equal(kernel.syncAddonPack({
    scenarios: [{ packId: 'org/scenario/raid', version: '1.0.0' }],
    regions: [{ packId: 'org/region/pacific', version: '2.0.0' }],
    vessels: [{ packId: 'org/vessel/carrier', version: '1.0.0' }],
  }), 3);

  assert.deepEqual(
    kernel.getUnifiedScenarios().map(s => s.id),
    ['org/scenario/raid', 'runway'],
  );
  assert.equal(kernel.extensions.has('worlds', 'org/region/pacific'), true);
  assert.equal(kernel.extensions.has('vessels', 'org/vessel/carrier'), true);

  const withPack = await kernel.getSessionContract({ onlyWhenAddonsActive: true });
  assert.equal(typeof withPack.worldHash, 'string');
  assert.equal(withPack.worldHash.length, 64);

  assert.equal(kernel.syncAddonPack(null), 0);
  const afterUnload = await kernel.getSessionContract({ onlyWhenAddonsActive: true });
  assert.deepEqual(afterUnload, { flight: 1 });
  assert.equal(kernel.extensions.has('worlds', 'org/region/pacific'), false);
  assert.equal(kernel.extensions.has('vessels', 'org/vessel/carrier'), false);
});
