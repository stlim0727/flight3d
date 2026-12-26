import test from 'node:test';
import assert from 'node:assert/strict';
import { AdaptivePixelRatioScaler } from '../src/config/adaptivePixelRatio.js';

test('AdaptivePixelRatioScaler leaves normal 30-60 fps flights at full base ratio', () => {
  const scaler = new AdaptivePixelRatioScaler();
  for (let i = 0; i < 180; i++) {
    assert.equal(scaler.recordFrame(16.7), 1);
  }
  for (let i = 0; i < 120; i++) {
    assert.equal(scaler.recordFrame(33.3), 1);
  }
  assert.equal(scaler.effectiveRatio(0.6375, 2560, 1440), 0.6375);
});

test('AdaptivePixelRatioScaler steps down on sustained GPU overload and respects short-edge floor', () => {
  const scaler = new AdaptivePixelRatioScaler();
  // Simulate ~7.4 fps (135 ms frames) for ~10 s
  for (let i = 0; i < 75; i++) {
    scaler.recordFrame(135);
  }
  assert.ok(scaler.scale < 1, 'scale should drop under sustained 135 ms frames');
  assert.equal(scaler.scale, scaler.config.minScale);
  // On 2560x1440 with baseRatio 0.6375, short-edge 540px floor gives 540/1440 = 0.375
  const effective = scaler.effectiveRatio(0.6375, 2560, 1440);
  assert.ok(effective <= 0.4, `expected reduced ratio <= 0.4, got ${effective}`);
  assert.ok(effective >= 0.375 - 1e-9, `expected legibility floor >= 0.375, got ${effective}`);
  // Cuts fragment fill area by >60%
  assert.ok((effective / 0.6375) ** 2 < 0.4);
});

test('AdaptivePixelRatioScaler recovers smoothly when frame times return below upThresholdMs', () => {
  const scaler = new AdaptivePixelRatioScaler();
  for (let i = 0; i < 40; i++) scaler.recordFrame(80);
  assert.ok(scaler.scale < 1);
  const droppedScale = scaler.scale;

  for (let i = 0; i < 600; i++) scaler.recordFrame(14);
  assert.ok(scaler.scale > droppedScale);
  assert.equal(scaler.scale, 1);
});

test('AdaptivePixelRatioScaler ignores outlier frames and resets cleanly', () => {
  const scaler = new AdaptivePixelRatioScaler();
  for (let i = 0; i < 20; i++) scaler.recordFrame(500); // tab-switch / stall outliers
  assert.equal(scaler.scale, 1);
  assert.equal(scaler.smoothedMs, null);

  for (let i = 0; i < 40; i++) scaler.recordFrame(80);
  assert.ok(scaler.scale < 1);
  scaler.reset();
  assert.equal(scaler.scale, 1);
  assert.equal(scaler.smoothedMs, null);
});
