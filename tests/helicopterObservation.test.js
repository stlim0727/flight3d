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
  it('filters out buildings behind the helicopter, occluded, and beyond visual range', () => {
    const rawBuildings = [
      { x: 0, z: -100, width: 30, depth: 30, height: 120, baseY: 0 },  // Ahead in FOV -> visible
      { x: 0, z: -180, width: 24, depth: 24, height: 100, baseY: 0 },  // Directly behind closer tower -> occluded
      { x: 0, z: 120, width: 30, depth: 30, height: 100, baseY: 0 },   // Behind -> stripped
      { x: 0, z: -380, width: 30, depth: 30, height: 100, baseY: 0 },  // Beyond range -> stripped
      { x: 25, z: 15, width: 10, depth: 10, height: 50, baseY: 0 },    // Behind FOV at ~22 m -> stripped (no 40 m leak)
      { x: 8, z: 6, width: 6, depth: 6, height: 50, baseY: 0 },        // Within rotor-disc peripheral bubble (<=10 m) -> visible
    ];
    const obs = buildHelicopterObservation(baseTel, rawBuildings, {
      fovHalfDeg: 80,
      maxRangeM: 210,
      peripheralBubbleM: 10,
      occlusionEnabled: true,
    });
    assert.equal(obs.visibleObstacles.length, 2);
    assert.deepEqual(obs.visibleObstacles.map(b => b.z), [6, -100]);
    assert.equal('hoverCollectiveEst' in obs, false);
    assert.ok(Object.isFrozen(obs));
    assert.ok(Object.isFrozen(obs.visibleObstacles));
  });

  it('rejects forbidden simulator/world and oracle keys at the harness contract boundary', () => {
    assert.throws(() => assertHelicopterObservation({ visibleObstacles: [], sim: {} }), /forbidden key/);
    assert.throws(() => assertHelicopterObservation({ visibleObstacles: [], foliage: {} }), /forbidden key/);
    assert.throws(() => assertHelicopterObservation({ visibleObstacles: [], buildingData: [] }), /forbidden key/);
    assert.throws(() => assertHelicopterObservation({ visibleObstacles: [], groundTruth: {} }), /forbidden key/);
    assert.throws(() => assertHelicopterObservation({ visibleObstacles: [], hoverCollectiveEst: 0.5 }), /hoverCollectiveEst/);
  });

  it('applies deterministic sensor noise to attitude, telemetry, and obstacles when enabled', () => {
    const rawBuildings = [
      { x: 0, z: -120, width: 30, depth: 30, height: 100, baseY: 0 },
    ];
    const a = buildHelicopterObservation(baseTel, rawBuildings, { noiseEnabled: true, tick: 42, seed: 's1' });
    const b = buildHelicopterObservation(baseTel, rawBuildings, { noiseEnabled: true, tick: 42, seed: 's1' });
    assert.deepEqual(a.position, b.position);
    assert.notDeepEqual(a.position, baseTel.position);
    assert.notDeepEqual(a.quaternion, baseTel.quaternion);
    assert.notEqual(a.visibleObstacles[0].x, rawBuildings[0].x);
    assert.notEqual(a.visibleObstacles[0].z, rawBuildings[0].z);
  });

  it('validates helicopter commands through shared PilotProtocol', () => {
    const ok = validateHelicopterCommand({ collective: 0.55, elevator: -0.2, aileron: 0.3, rudder: -0.1 });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.command, { collective: 0.55, elevator: -0.2, aileron: 0.3, rudder: -0.1 });
    assert.equal(validateHelicopterCommand({ collective: 1.5, elevator: 0, aileron: 0, rudder: 0 }).ok, false);
    assert.equal(validateHelicopterCommand({ collective: 0.5, elevator: Number.NaN, aileron: 0, rudder: 0 }).ok, false);
  });
});
