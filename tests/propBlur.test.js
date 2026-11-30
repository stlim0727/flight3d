import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createPropBlurDisc, disposePropBlur, propellerRadius, updatePropBlur } from '../src/aircraft/propBlur.js';

function propeller(radius = 2) {
  const parent = new THREE.Group();
  const node = new THREE.Group();
  node.name = 'test_propeller';
  parent.add(node);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-radius, 0, 0, radius, 0, 0, 0, radius, 0], 3));
  node.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()));
  return { parent, node };
}

test('blur disc is sized from the propeller and stays out of shadow passes', () => {
  const { parent, node } = propeller(2);
  const disc = createPropBlurDisc(node, 'z');
  assert.ok(disc);
  assert.equal(disc.parent, parent);
  assert.ok(Math.abs(disc.scale.x - 2) < 1e-9);
  assert.equal(disc.castShadow, false);
  assert.equal(disc.receiveShadow, false);
  assert.equal(disc.material.transparent, true);
  assert.equal(disc.material.depthWrite, false);
  assert.equal(disc.visible, false);
});

test('blur disc inherits a non-unit propeller node scale', () => {
  const { parent, node } = propeller(2);
  node.scale.setScalar(0.01);
  const disc = createPropBlurDisc(node, 'z');
  assert.ok(disc);
  assert.ok(Math.abs(disc.scale.x - 0.02) < 1e-9, `disc scale=${disc.scale.x}`);

  parent.updateMatrixWorld(true);
  const discRadius = new THREE.Box3().setFromObject(disc).getSize(new THREE.Vector3()).x / 2;
  const bladeRadius = new THREE.Box3().setFromObject(node).getSize(new THREE.Vector3()).x / 2;
  assert.ok(Math.abs(discRadius - bladeRadius) < 1e-6, `disc=${discRadius}, blades=${bladeRadius}`);
});

test('non-uniform scale is remapped for X-axis propellers', () => {
  const parent = new THREE.Group();
  const node = new THREE.Group();
  node.name = 'x_axis_propeller';
  node.scale.set(0.01, 1, 1);
  parent.add(node);
  const geometry = new THREE.BufferGeometry();
  // Blades lie in the YZ plane: X is the rotation axis.
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, -2, 0, 0, 2, 0, 0, 0, -2, 0, 0, 2], 3));
  node.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()));

  const disc = createPropBlurDisc(node, 'x');
  assert.ok(disc);
  assert.ok(Math.abs(disc.scale.x - 2) < 1e-9, `disc x=${disc.scale.x}`);
  assert.ok(Math.abs(disc.scale.y - 2) < 1e-9, `disc y=${disc.scale.y}`);
  assert.ok(Math.abs(disc.scale.z - 0.02) < 1e-9, `disc z=${disc.scale.z}`);

  parent.updateMatrixWorld(true);
  const discSize = new THREE.Box3().setFromObject(disc).getSize(new THREE.Vector3());
  const bladeSize = new THREE.Box3().setFromObject(node).getSize(new THREE.Vector3());
  assert.ok(Math.abs(discSize.y - bladeSize.y) < 1e-6, `y: ${discSize.y} vs ${bladeSize.y}`);
  assert.ok(Math.abs(discSize.z - bladeSize.z) < 1e-6, `z: ${discSize.z} vs ${bladeSize.z}`);
});

test('blur opacity follows RPM and clears at shutdown', () => {
  const { node } = propeller(1);
  const disc = createPropBlurDisc(node, 'z');
  updatePropBlur(disc, 0);
  assert.equal(disc.visible, false);
  assert.equal(disc.material.opacity, 0);

  updatePropBlur(disc, 700);
  const idleOpacity = disc.material.opacity;
  updatePropBlur(disc, 2700);
  assert.ok(disc.visible);
  assert.ok(disc.material.opacity > idleOpacity);
  assert.ok(Math.abs(disc.material.opacity - 0.62) < 1e-9);

  disposePropBlur(disc);
  assert.equal(disc.parent, null);
});

test('blade materials fade with blur without touching shared materials', () => {
  const { node } = propeller(1);
  const shared = new THREE.MeshBasicMaterial({ color: 0x123456 });
  node.children[0].material = shared;
  const disc = createPropBlurDisc(node, 'z');
  const faded = node.children[0].material;
  assert.notEqual(faded, shared, 'prop mesh must receive its own material clone');

  updatePropBlur(disc, 0);
  assert.equal(faded.opacity, 1);
  updatePropBlur(disc, 2700);
  assert.ok(faded.opacity < 0.15, `blade opacity=${faded.opacity}`);
  assert.equal(shared.opacity, 1, 'shared source material must stay opaque');

  updatePropBlur(disc, 0);
  assert.equal(faded.opacity, 1);
  disposePropBlur(disc);
  assert.equal(node.children[0].material, shared, 'dispose must restore the source material');
});

test('compact spinner stays opaque while blades fade', () => {
  const { node } = propeller(2);
  const blade = node.children[0];
  const spinnerGeometry = new THREE.BufferGeometry();
  spinnerGeometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0], 3));
  const spinner = new THREE.Mesh(spinnerGeometry, new THREE.MeshBasicMaterial());
  node.add(spinner);

  const disc = createPropBlurDisc(node, 'z');
  updatePropBlur(disc, 2700);
  assert.ok(blade.material.opacity < 0.15, 'blades must fade');
  assert.equal(spinner.material.opacity, 1, 'spinner must stay opaque');
  assert.equal(spinner.material.transparent, false, 'spinner material must not be cloned for fading');
});

test('separately bound spinner and blades use the shared prop radius', () => {
  const parent = new THREE.Group();
  const blades = new THREE.Group();
  const spinner = new THREE.Group();
  parent.add(blades, spinner);
  const bladeMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  bladeMesh.geometry.setAttribute('position', new THREE.Float32BufferAttribute([-2, 0, 0, 2, 0, 0, 0, 2, 0], 3));
  blades.add(bladeMesh);
  const spinnerMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  spinnerMesh.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0], 3));
  spinner.add(spinnerMesh);

  const referenceRadius = Math.max(propellerRadius(blades, 'z'), propellerRadius(spinner, 'z'));
  updatePropBlur(createPropBlurDisc(blades, 'z', referenceRadius), 2700);
  updatePropBlur(createPropBlurDisc(spinner, 'z', referenceRadius), 2700);
  assert.ok(bladeMesh.material.opacity < 0.15, 'blades must fade');
  assert.equal(spinnerMesh.material.opacity, 1, 'separately bound spinner must stay opaque');
});

test('disc plane follows the declared rotation axis', () => {
  const { node } = propeller(2);
  const disc = createPropBlurDisc(node, 'x');
  assert.ok(Math.abs(disc.quaternion.y - Math.SQRT1_2) < 1e-9);
  assert.ok(Math.abs(disc.scale.x - 2) < 1e-9);
});
