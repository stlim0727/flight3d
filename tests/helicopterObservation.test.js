import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHelicopterObservation,
  assertHelicopterObservation,
  validateHelicopterCommand,
} from '../src/pilot/HelicopterObservation.js';

const baseTel = {
  position: [0, 25, 0],
  velocity: [0, 0, -20],
  quaternion: [0, 0, 0, 1], // Facing -Z
  angularVelocity: [0, 0, 0],
  agl: 25,
  onGround: false,
  torquePct: 50,
  hoverCollectiveEst: 0.5,
};

describe('HelicopterObservation (outer harness boundary)', () => {
  it('filters out buildings behind the helicopter and beyond visual range', () => {
    const rawBuildings = [
      { x: 0, z: -120, width: 30, depth: 30, height: 100, baseY: 0 },  // Ahead in FOV -> visible
      { x: 0, z: 120, width: 30, depth: 30, height: 100, baseY: 0 },   // Behind -> stripped
      { x: 0, z: -380, width: 30, depth: 30, height: 100, baseY: 0 },  // Beyond range -> stripped
      { x: 25, z: 15, width: 10, depth: 10, height: 50, baseY: 0 },    // Within close peripheral bubble -> visible
    ];
    const obs = buildHelicopterObservation(baseTel, rawBuildings, {
      fovHalfDeg: 80,
      maxRangeM: 210,
    });
    assert.equal(obs.visibleObstacles.length, 2);
    assert.deepEqual(obs.visibleObstacles.map(b => b.z), [-120, 15]);
    assert.ok(Object.isFrozen(obs));
    assert.ok(Object.isFrozen(obs.visibleObstacles));
  });

  it('rejects forbidden simulator/world keys at the harness contract boundary', () => {
    assert.throws(() => assertHelicopterObservation({ visibleObstacles: [], sim: {} }), /forbidden key/);
    assert.throws(() => assertHelicopterObservation({ visibleObstacles: [], foliage: {} }), /forbidden key/);
    assert.throws(() => assertHelicopterObservation({ visibleObstacles: [], buildingData: [] }), /forbidden key/);
    assert.throws(() => assertHelicopterObservation({ visibleObstacles: [], groundTruth: {} }), /forbidden key/);
  });

  it('applies deterministic sensor noise when enabled', () => {
    const a = buildHelicopterObservation(baseTel, [], { noiseEnabled: true, tick: 42, seed: 's1' });
    const b = buildHelicopterObservation(baseTel, [], { noiseEnabled: true, tick: 42, seed: 's1' });
    assert.deepEqual(a.position, b.position);
    assert.notDeepEqual(a.position, baseTel.position);
  });

  it('validates helicopter commands through shared PilotProtocol', () => {
    const ok = validateHelicopterCommand({ collective: 0.55, elevator: -0.2, aileron: 0.3, rudder: -0.1 });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.command, { collective: 0.55, elevator: -0.2, aileron: 0.3, rudder: -0.1 });
    assert.equal(validateHelicopterCommand({ collective: 1.5, elevator: 0, aileron: 0, rudder: 0 }).ok, false);
    assert.equal(validateHelicopterCommand({ collective: 0.5, elevator: Number.NaN, aileron: 0, rudder: 0 }).ok, false);
  });
});
