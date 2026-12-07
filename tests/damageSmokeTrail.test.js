import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SmokeTrail, damageSmokeProfile } from '../src/weapons/MissileCombatView.js';

test('SmokeTrail particles age, fade alpha monotonically, and expire cleanly', () => {
  const scene = new THREE.Scene();
  const trail = new SmokeTrail(scene, { max: 32, size: 3.4, life: 2.0, spread: 4.5, spacing: 2.0 });

  trail.update(0.016, new THREE.Vector3(0, 100, 0), true);
  assert.equal(trail.count, 1);
  assert.equal(trail.done, false);
  assert.ok(trail.spreads[0] >= 4.0, 'particle should have spread > 1');
  assert.ok(trail.seeds[0] >= 0 && trail.seeds[0] < 1, 'particle seed should be normalized');

  // Advance partway through life; ageFrac should grow and alpha should fade after initial ramp.
  trail.update(0.6, null, false);
  const alphaEarly = trail.colors[3];
  assert.ok(trail.ageFracs[0] > 0.15 && trail.ageFracs[0] < 0.5, `unexpected ageFrac: ${trail.ageFracs[0]}`);

  trail.update(0.8, null, false);
  const alphaLate = trail.colors[3];
  assert.ok(alphaLate < alphaEarly, `expected alpha to fade (${alphaLate} < ${alphaEarly})`);
  assert.ok(trail.ageFracs[0] > 0.5);

  // Advance past lifetime; particle should expire and mark trail done.
  trail.update(1.5, null, false);
  assert.equal(trail.count, 0);
  assert.equal(trail.done, true);
  trail.dispose();
});

test('SmokeTrail applies per-emit color, alpha, and spread updates dynamically', () => {
  const scene = new THREE.Scene();
  const trail = new SmokeTrail(scene, { max: 32, spacing: 1.0 });

  trail.update(0.016, new THREE.Vector3(0, 0, 0), true, {
    r: 0.75, g: 0.78, b: 0.80, alpha: 0.25, spread: 3.2,
  });
  trail.update(0.016, new THREE.Vector3(0, 0, -5), true, {
    r: 0.16, g: 0.15, b: 0.15, alpha: 0.65, spread: 5.5,
  });

  assert.ok(trail.count >= 2);
  const last = trail.count - 1;
  assert.ok(trail.colors[0] > 0.7, 'first particle retains light mist color');
  assert.ok(trail.colors[last * 4] < 0.2, 'later particle reflects heavy soot color');
  assert.ok(trail.spreads[last] > trail.spreads[0], 'later particle has larger spread');
  trail.dispose();
});

test('damageSmokeProfile differentiates light, engine, and burning damage and varies by target id', () => {
  const light = damageSmokeProfile({ id: 'zero-1', damage: 0.2, damageZones: { wingL: 0.2 } }, 1.0);
  const engine = damageSmokeProfile({ id: 'zero-1', damage: 0.42, damageZones: { engine: 0.4 } }, 1.0);
  const burning = damageSmokeProfile({ id: 'zero-1', damage: 0.78, localizedDamage: { burning: true, zones: { fuselage: 0.8 } } }, 1.0);

  assert.equal(light.onFire, false);
  assert.equal(engine.onFire, false);
  assert.equal(burning.onFire, true);

  assert.ok(light.r > engine.r && engine.r > burning.r, 'smoke darkens with severity');
  assert.ok(burning.spread > light.spread, 'burning smoke spreads wider than light mist');
  assert.ok(burning.life > light.life, 'burning smoke lingers longer than light mist');

  const otherTarget = damageSmokeProfile({ id: 'val-7', damage: 0.42, damageZones: { engine: 0.4 } }, 1.0);
  assert.notEqual(engine.spread, otherTarget.spread, 'different aircraft should have distinct smoke profiles');
});
