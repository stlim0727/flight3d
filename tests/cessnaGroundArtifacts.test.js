import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import {
  GROUND_ARTIFACT_NODES,
  GROUND_ARTIFACT_MATERIALS
} from '../src/aircraft/Cessna172.js';

// Node names, hierarchy and materials live in the glTF JSON chunk, so the shipped
// asset can be audited without a WebGL context or a Draco decode.
function readAsset() {
  const bytes = fs.readFileSync(new URL('../public/models/c172.glb', import.meta.url));
  return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8'));
}

// Mirror of the visibility rules applied while the loader traverses the model.
function classify(asset) {
  const materialNames = (asset.materials || []).map(m => m.name || '');
  const parentOf = new Map();
  asset.nodes.forEach((node, index) => (node.children || [])
    .forEach(child => parentOf.set(child, index)));
  const sanitized = asset.nodes.map(node =>
    THREE.PropertyBinding.sanitizeNodeName(node.name || ''));

  const hidden = [];
  const visible = [];
  asset.nodes.forEach((node, index) => {
    if (node.mesh === undefined) return;
    let underArtifactNode = false;
    for (let cursor = index; cursor !== undefined; cursor = parentOf.get(cursor)) {
      if (GROUND_ARTIFACT_NODES.has(sanitized[cursor])) {
        underArtifactNode = true;
        break;
      }
    }
    const materials = asset.meshes[node.mesh].primitives
      .map(primitive => materialNames[primitive.material] ?? '');
    const isArtifact = underArtifactNode || materials.some(material =>
      GROUND_ARTIFACT_MATERIALS.some(marker => material.includes(marker)));
    (isArtifact ? hidden : visible).push(node.name || `node_${index}`);
  });
  return { hidden, visible };
}

describe('C172 ground artifact removal', () => {
  const asset = readAsset();
  const { hidden, visible } = classify(asset);

  it('keeps loader node names in the sanitized form GLTFLoader produces', () => {
    // PropertyBinding.sanitizeNodeName strips the dots from the authored names, so a
    // dotted literal silently matches nothing.
    assert.equal(GROUND_ARTIFACT_NODES.size, 7);
    for (const name of GROUND_ARTIFACT_NODES) {
      assert.equal(name, THREE.PropertyBinding.sanitizeNodeName(name));
      assert.ok(!name.includes('.'), `${name} must not contain a dot`);
    }
  });

  it('ships without the mooring assembly and its textures', () => {
    // scripts/optimize-glb-textures.mjs strips what the loader would hide (tie-down
    // straps, spreader bars, cables, chock bar and concrete pad), so the asset no
    // longer downloads or decodes it. The loader rules stay as a guard.
    assert.deepEqual(hidden, []);
    const sceneNames = new Set(asset.nodes.map(node =>
      THREE.PropertyBinding.sanitizeNodeName(node.name || '')));
    for (const name of GROUND_ARTIFACT_NODES) {
      assert.ok(!sceneNames.has(name), `${name} is still in c172.glb`);
    }
    for (const material of asset.materials) {
      assert.ok(!GROUND_ARTIFACT_MATERIALS.some(marker => material.name.includes(marker)),
        `${material.name} is a ground artifact material`);
    }
  });

  it('keeps the airframe rendered', () => {
    for (const part of ['Object_10', 'Object_54', 'Object_4', 'Object_19', 'Object_39', 'Object_37']) {
      assert.ok(visible.includes(part), `${part} must stay visible`);
    }
    // A glTF mesh may be referenced by several nodes, so the auditable population is
    // mesh-bearing nodes rather than the mesh definitions.
    const meshNodes = asset.nodes.filter(node => node.mesh !== undefined).length;
    assert.equal(hidden.length + visible.length, meshNodes);
  });
});
