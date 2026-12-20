import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { applyLogarithmicDepthBuffer } from '../src/config/depthBufferMode.js';

function fixture(log) {
  const scene = new THREE.Scene();
  const shared = new THREE.MeshBasicMaterial();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(), shared), new THREE.Mesh(new THREE.BoxGeometry(), shared));
  const camera = new THREE.PerspectiveCamera(58, 1, log ? 0.08 : 0.2, 45000);
  return { renderer: { capabilities: { logarithmicDepthBuffer: log } }, scene, cameraSystem: { camera, logarithmicDepthBuffer: log }, shared };
}

test('switching off log depth recompiles materials and widens the cockpit near plane', () => {
  const f = fixture(true);
  const version = f.shared.version;
  assert.equal(applyLogarithmicDepthBuffer(f, false), true);
  assert.equal(f.renderer.capabilities.logarithmicDepthBuffer, false);
  assert.equal(f.cameraSystem.logarithmicDepthBuffer, false);
  assert.equal(f.cameraSystem.camera.near, 0.2);
  assert.equal(f.shared.version, version + 1);
});

test('switching on restores the near plane; no-op when unchanged; chase near untouched', () => {
  const f = fixture(false);
  assert.equal(applyLogarithmicDepthBuffer(f, false), false);
  assert.equal(applyLogarithmicDepthBuffer(f, true), true);
  assert.equal(f.cameraSystem.camera.near, 0.08);
  const chase = fixture(true);
  chase.cameraSystem.camera.near = 0.25;
  applyLogarithmicDepthBuffer(chase, false);
  assert.equal(chase.cameraSystem.camera.near, 0.25);
});
