import { LoadingManager } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { isChecksumOptionalUrl, shouldVerifyAddonChecksum } from './addonChecksumPolicy.js';

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_JSON_BYTES = 256 * 1024;
const MAX_TRIANGLES = 25_000;
const MAX_NODES = 64;
const MAX_ACCESSOR_VALUES = 200_000;

async function readGlb(response) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error('entity-model-fetch-failed');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      length += chunk.value.byteLength;
      if (length > MAX_BYTES) {
        await reader.cancel();
        throw new Error('entity-model-size');
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

function readGlbDocument(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 28 || view.getUint32(0, true) !== 0x46546c67
    || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== view.byteLength
    || view.getUint32(16, true) !== 0x4e4f534a) throw new Error('invalid-entity-glb');
  const jsonBytes = view.getUint32(12, true);
  const binHeader = 20 + jsonBytes;
  if (jsonBytes > MAX_JSON_BYTES || binHeader + 8 > view.byteLength
    || view.getUint32(binHeader + 4, true) !== 0x004e4942
    || binHeader + 8 + view.getUint32(binHeader, true) !== view.byteLength) throw new Error('invalid-entity-glb-chunks');
  const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonBytes)));
  return { doc, binOffset: binHeader + 8, view };
}

function validateImages(images, bufferViews, binOffset, view) {
  let pixels = 0;
  for (const image of images) {
    const part = bufferViews[image.bufferView];
    if (image.uri !== undefined || image.mimeType !== 'image/png' || !part || part.byteLength < 33) {
      throw new Error('entity-model-requires-embedded-png');
    }
    const offset = binOffset + (part.byteOffset ?? 0);
    if (view.getUint32(offset) !== 0x89504e47 || view.getUint32(offset + 4) !== 0x0d0a1a0a
      || view.getUint32(offset + 8) !== 13 || view.getUint32(offset + 12) !== 0x49484452) {
      throw new Error('invalid-entity-model-png');
    }
    const width = view.getUint32(offset + 16);
    const height = view.getUint32(offset + 20);
    pixels += width * height;
    if (!width || !height || width > 1024 || height > 1024 || pixels > 1024 ** 2) {
      throw new Error('entity-model-texture-budget');
    }
  }
}

function validateGlb(buffer) {
  const { doc, binOffset, view } = readGlbDocument(buffer);
  const { nodes = [], meshes = [], accessors = [], bufferViews = [], images = [], scenes = [] } = doc;
  const binLength = view.byteLength - binOffset;
  const count = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;
  const extensions = [...(doc.extensionsUsed ?? []), ...(doc.extensionsRequired ?? [])];
  const materialExtensions = (doc.materials ?? []).flatMap(material => Object.keys(material.extensions ?? {}));
  if (doc.asset?.version !== '2.0' || doc.buffers?.length !== 1 || doc.buffers[0].uri !== undefined
    || !count(doc.buffers[0].byteLength, binLength) || scenes.length !== 1
    || [...extensions, ...materialExtensions].some(name => name !== 'KHR_materials_unlit') || (doc.skins?.length ?? 0)
    || (doc.animations?.length ?? 0) || nodes.length > MAX_NODES || meshes.length > MAX_NODES
    || accessors.length > 256 || bufferViews.length > 256 || images.length > 8
    || (doc.textures?.length ?? 0) > 8 || (doc.materials?.length ?? 0) > 32) throw new Error('entity-model-budget');
  for (const part of bufferViews) {
    if (part.extensions || part.buffer !== 0 || !count(part.byteLength, binLength)
      || !count(part.byteOffset ?? 0, binLength - part.byteLength)) throw new Error('invalid-entity-model-buffer');
  }
  let accessorValues = 0;
  for (const accessor of accessors) {
    if (accessor.sparse || !bufferViews[accessor.bufferView] || !count(accessor.count, MAX_ACCESSOR_VALUES)
      || !['SCALAR', 'VEC2', 'VEC3', 'VEC4'].includes(accessor.type)) throw new Error('invalid-entity-model-accessor');
    accessorValues += accessor.count;
  }
  if (accessorValues > MAX_ACCESSOR_VALUES) throw new Error('entity-model-accessor-budget');

  // Reject repeated nodes, cycles and unreachable nodes before GLTFLoader traverses them.
  const pending = [...scenes[0].nodes];
  const visited = new Set();
  let triangles = 0;
  let draws = 0;
  while (pending.length) {
    const index = pending.pop();
    const node = nodes[index];
    if (!Number.isSafeInteger(index) || !node || visited.has(index) || node.camera !== undefined
      || node.skin !== undefined || node.extensions) throw new Error('invalid-entity-model-node');
    visited.add(index);
    for (const child of node.children ?? []) pending.push(child);
    if (node.mesh === undefined) continue;
    const mesh = meshes[node.mesh];
    for (const primitive of mesh.primitives) {
      const positions = accessors[primitive.attributes.POSITION];
      const indices = primitive.indices === undefined ? positions : accessors[primitive.indices];
      if (positions?.type !== 'VEC3' || positions.componentType !== 5126 || !indices
        || (primitive.indices !== undefined && (indices.type !== 'SCALAR'
          || ![5121, 5123, 5125].includes(indices.componentType)))
        || primitive.targets || primitive.extensions
        || (primitive.mode ?? 4) !== 4) throw new Error('invalid-entity-model-primitive');
      triangles += Math.floor(indices.count / 3);
      if (++draws > 32 || triangles > MAX_TRIANGLES) throw new Error('entity-model-render-budget');
    }
  }
  if (visited.size !== nodes.length || !draws) throw new Error('invalid-entity-model-scene');
  validateImages(images, bufferViews, binOffset, view);
}

export async function loadScenarioEntityModel({ url, sha256 }, { signal, fetchImpl = globalThis.fetch } = {}) {
  if (!url || (!sha256 && !isChecksumOptionalUrl(url))) {
    throw new Error('entity-model-checksum-required');
  }
  const response = await fetchImpl(url, { signal, credentials: 'omit', redirect: 'error' });
  const buffer = await readGlb(response);
  if (shouldVerifyAddonChecksum(url, sha256)) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
    const actual = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    if (actual !== sha256) throw new Error('entity-model-checksum-mismatch');
  }
  signal?.throwIfAborted();
  validateGlb(buffer);

  const manager = new LoadingManager();
  manager.setURLModifier(resource => {
    if (!resource.startsWith('blob:')) throw new Error('external-entity-model-resource');
    return resource;
  });
  const gltf = await new GLTFLoader(manager).parseAsync(buffer, '');
  return gltf.scene;
}
