import assert from 'node:assert/strict';
import test from 'node:test';
import { createSimulatorKernel } from '../src/core/createSimulatorKernel.js';
import { PROTOCOL_VERSION, compatibilityFailure } from '../src/multiplayer/compatibility.js';

test('getSessionContract omits worldHash for vanilla core sessions and enforces it when addons are active', async () => {
  const kernel = createSimulatorKernel();

  // Vanilla core-only session stays backward compatible with legacy peers.
  const vanillaContract = await kernel.getSessionContract({ onlyWhenAddonsActive: true });
  assert.deepEqual(vanillaContract, { flight: 1 });
  assert.equal(compatibilityFailure({ version: PROTOCOL_VERSION }, vanillaContract), null);

  // Adding a UI-only addon still keeps vanilla compatibility.
  kernel.extensions.register('uiSlots', { id: 'hud.addon', scope: 'ui' }, { owner: 'ui-pack' });
  const withUiOnly = await kernel.getSessionContract({ onlyWhenAddonsActive: true });
  assert.deepEqual(withUiOnly, { flight: 1 });

  // Adding a simulation-affecting addon activates strict worldHash negotiation.
  kernel.extensions.register('aircraft', { id: 'org/aircraft/jet', version: '1.2.0', scope: 'simulation' }, { owner: 'jet-pack' });
  const withAddon = await kernel.getSessionContract({ onlyWhenAddonsActive: true });
  assert.equal(withAddon.flight, 1);
  assert.equal(typeof withAddon.worldHash, 'string');
  assert.equal(withAddon.worldHash.length, 64);
  assert.equal(compatibilityFailure({ version: PROTOCOL_VERSION }, withAddon), 'world-hash');
  assert.equal(compatibilityFailure({ version: PROTOCOL_VERSION, contract: withAddon }, withAddon), null);
});
