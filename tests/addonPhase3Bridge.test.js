import assert from 'node:assert/strict';
import test from 'node:test';
import { createSimulatorKernel } from '../src/core/createSimulatorKernel.js';
import { createUiSlotRegistry } from '../src/ui/UiSlotRegistry.js';
import {
  resolveFlightUiPanelsFromSlots,
  slotContributionToFlightUiPanel,
  syncUiSlotsToFlightUi,
} from '../src/ui/uiSlotBridge.js';
import {
  PROTOCOL_VERSION,
  compatibilityFailure,
  createSessionContract,
} from '../src/multiplayer/compatibility.js';

test('createSessionContract validates worldHash and pairs with compatibilityFailure', async () => {
  const kernel = createSimulatorKernel();
  const contract = await kernel.getSessionContract();
  assert.equal(contract.flight, 1);
  assert.equal(typeof contract.worldHash, 'string');
  assert.equal(contract.worldHash.length, 64);

  assert.equal(compatibilityFailure({ version: PROTOCOL_VERSION, contract }, contract), null);
  assert.equal(compatibilityFailure({ version: PROTOCOL_VERSION }, contract), 'world-hash');
  assert.throws(() => createSessionContract({ flight: 0 }), /positive integer/);
  assert.throws(() => createSessionContract({ worldHash: 'bad' }), /SHA-256/);
});

test('uiSlotBridge maps HUD slots to FlightUiPlanner descriptors with overlap defaults', () => {
  const slots = createUiSlotRegistry();
  slots.register({ id: 'mission', slot: 'hud.topCenter', title: 'Mission', essential: true, priority: 1000 });
  slots.register({ id: 'toast', slot: 'hud.bottomCenter', title: 'Toast', when: ctx => ctx.showToast });
  slots.register({ id: 'card', slot: 'lobby.cards', title: 'Lobby card' });

  assert.equal(slotContributionToFlightUiPanel({ id: 'card', slot: 'lobby.cards' }), null);

  const hiddenToast = resolveFlightUiPanelsFromSlots(slots, { showToast: false });
  assert.deepEqual(hiddenToast.map(p => [p.id, p.preferredPosition, p.overlap]), [
    ['mission', 'top-center', false],
  ]);

  const withToast = resolveFlightUiPanelsFromSlots(slots, { showToast: true });
  assert.deepEqual(withToast.map(p => [p.id, p.preferredPosition, p.overlap]), [
    ['mission', 'top-center', false],
    ['toast', 'bottom-center', true],
  ]);
});

test('syncUiSlotsToFlightUi pushes visible panels and clears owner when empty', () => {
  const slots = createUiSlotRegistry();
  slots.register({ id: 'gauge', slot: 'hud.topRight', title: 'Gauge', when: ctx => ctx.active });
  const calls = [];
  const flightUi = { setPanels: (owner, panels) => calls.push([owner, panels ?? null]) };

  assert.equal(syncUiSlotsToFlightUi(slots, flightUi, { active: true }), 1);
  assert.equal(syncUiSlotsToFlightUi(slots, flightUi, { active: false }), 0);
  assert.equal(calls[0][0], 'ui-slots');
  assert.equal(calls[0][1].length, 1);
  assert.deepEqual(calls[1], ['ui-slots', null]);
});
