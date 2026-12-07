import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Logger } from '@gltf-transform/core';
import draco3d from 'draco3dgltf';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createGltfIO } from '../../scripts/decimate-glb-assets.mjs';

// public/models/f-16.glb ships Draco geometry and WebP textures
// (scripts/optimize-glb-textures.mjs). Node has neither DRACOLoader workers nor a
// DOM image decoder, so tests decode it with glTF-Transform instead.
const F16_GLB_PATH = fileURLToPath(new URL('../../public/models/f-16.glb', import.meta.url));

/** The GLB's own JSON chunk: node names, materials and asset.extras metadata. */
export function readF16Json() {
  const bytes = readFileSync(F16_GLB_PATH);
  const jsonLength = bytes.readUInt32LE(12);
  return JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8'));
}

let ioPromise;
function f16IO() {
  ioPromise ??= draco3d.createDecoderModule({})
    .then(decoder => createGltfIO({ decoder }).setLogger(new Logger(Logger.Verbosity.WARN)));
  return ioPromise;
}

/** A fresh, decoded glTF-Transform Document of the shipped F-16. */
export async function readF16Document() {
  return (await f16IO()).read(F16_GLB_PATH);
}

/**
 * The shipped hierarchy, geometry and material factors parsed by GLTFLoader,
 * without textures and with Draco decoded, so it loads in Node.
 */
export async function loadUntexturedF16Asset() {
  const io = await f16IO();
  const document = await io.read(F16_GLB_PATH);
  const root = document.getRoot();
  for (const texture of root.listTextures()) texture.dispose();
  for (const extension of root.listExtensionsUsed()) extension.dispose();
  const bytes = await io.writeBinary(document);
  return new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
}
