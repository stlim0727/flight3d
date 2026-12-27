import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveAddonAircraftCapabilities } from '../src/addons/aircraftPackBinding.js';

test('deriveAddonAircraftCapabilities maps Pacific War-style aircraft fields to canonical capabilities', () => {
  const caps = deriveAddonAircraftCapabilities(
    { role: 'fighter', livery: { base: '#2b4a6f' }, capabilities: ['carrier-capable', 'guns'] },
    { specs: { type: 'fighter', propulsion: 'propeller' }, audio: { engineType: 'piston' } },
    { guns: [{ id: 'browning-50' }], bomb: { id: 'an-m64' } },
  );
  assert.deepEqual(caps, ['bomb', 'carrier-capable', 'custom-livery', 'fighter', 'guns', 'propeller']);
});

test('deriveAddonAircraftCapabilities handles rotorcraft and missiles cleanly', () => {
  const caps = deriveAddonAircraftCapabilities(
    {},
    { specs: { type: 'rotorcraft' } },
    { missiles: true },
  );
  assert.deepEqual(caps, ['missiles', 'rotorcraft']);
});
