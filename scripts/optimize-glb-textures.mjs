#!/usr/bin/env node
// Cut the texture payload of runtime aircraft GLBs (issue #1303).
//
// The C172 GLB was texture-bound: 6.85 MB of its 7.91 MB were 1024² PNG and
// JPEG maps, and mesh decimation could not shrink it (see asset-lod.md). For
// every target this script rewrites the GLB in place:
//
// 1. removes geometry the runtime always hides (for the C172: the mooring
//    assembly and concrete pad matched by GROUND_ARTIFACT_NODES and
//    GROUND_ARTIFACT_MATERIALS in src/aircraft/Cessna172.js), so those bytes
//    are neither downloaded nor decoded;
// 2. prunes what is left unused and turns single-colour textures into material
//    factors (prune's solid-texture pass, sRGB-aware), which also frees their
//    GPU memory. Maps whose channels vary by at most NEAR_SOLID_TOLERANCE levels
//    (an invisible 1-2% wobble) are first replaced by their mean colour so they
//    fold into factors too;
// 3. re-encodes the remaining PNG/JPEG maps as WebP (EXT_texture_webp, decoded
//    natively by GLTFLoader). Colour and metal/roughness maps use lossy WebP;
//    normal maps use near-lossless WebP so lighting keeps its shape. An image is
//    kept as-is when WebP would be larger.
//
// Nodes, node names, materials, animations and vertex attributes stay intact,
// and Draco compression is re-applied. Already-WebP images are skipped, so a
// second run only re-encodes geometry. The original sources remain in git
// history (e.g. `git show 6dc9d814:public/models/c172.glb`).
//
// Regenerate: npm run build:textures [-- --dry-run]
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Logger, PropertyType } from '@gltf-transform/core';
import { KHRDracoMeshCompression } from '@gltf-transform/extensions';
import { prune, textureCompress } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import sharp from 'sharp';
import * as THREE from 'three';
import { GROUND_ARTIFACT_MATERIALS, GROUND_ARTIFACT_NODES } from '../src/aircraft/Cessna172.js';
import { createGltfIO } from './decimate-glb-assets.mjs';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
export const MODELS_DIRECTORY = path.join(ROOT_DIR, 'public', 'models');

// Lossy quality for colour and metal/roughness maps. 85 keeps panel lettering
// and livery edges clean in the cockpit view while cutting most PNG bytes.
export const COLOR_WEBP_QUALITY = 85;
// Near-lossless preprocessing quality for normal maps (0-100, higher = closer to
// lossless). Lossy WebP blocks show as faceted shading on curved panels.
export const NORMAL_WEBP_QUALITY = 60;
// Largest per-channel spread (0-255) of a map still treated as one colour.
export const NEAR_SOLID_TOLERANCE = 4;

export const TEXTURE_TARGETS = [
  {
    file: 'c172.glb',
    hiddenNodes: GROUND_ARTIFACT_NODES,
    hiddenMaterialMarkers: GROUND_ARTIFACT_MATERIALS,
  },
];

function disposeSubtree(node, removed) {
  const subtree = [];
  node.traverse(child => subtree.push(child));
  for (const child of subtree.reverse()) {
    removed.push(child.getName());
    child.dispose();
  }
}

/**
 * Removes what the runtime loader hides, using the same rules: every node (and
 * its subtree) whose sanitized name is in `hiddenNodes`, and every primitive
 * whose material name contains one of `hiddenMaterialMarkers` (GLTFLoader turns
 * each primitive into its own THREE.Mesh, which the loader hides on its own).
 * A node left without primitives is removed as well. Returns removed node names.
 */
export function removeHiddenNodes(document, { hiddenNodes = new Set(), hiddenMaterialMarkers = [] } = {}) {
  const removed = [];
  const hasHiddenMaterial = primitive => {
    const name = primitive.getMaterial()?.getName() ?? '';
    return hiddenMaterialMarkers.some(marker => name.includes(marker));
  };

  for (const node of document.getRoot().listNodes()) {
    if (node.isDisposed()) continue;
    if (hiddenNodes.has(THREE.PropertyBinding.sanitizeNodeName(node.getName()))) {
      disposeSubtree(node, removed);
    }
  }
  for (const mesh of document.getRoot().listMeshes()) {
    const primitives = mesh.listPrimitives();
    const hidden = primitives.filter(hasHiddenMaterial);
    if (hidden.length === 0) continue;
    if (hidden.length === primitives.length) {
      for (const node of mesh.listParents().filter(parent => parent.propertyType === PropertyType.NODE)) {
        if (!node.isDisposed()) disposeSubtree(node, removed);
      }
    }
    for (const primitive of hidden) primitive.dispose();
  }
  return removed;
}

function textureBytes(document) {
  return document.getRoot().listTextures().reduce((sum, texture) => sum + (texture.getImage()?.byteLength ?? 0), 0);
}

/**
 * Replaces every texture whose channels each span at most `tolerance` levels
 * with a tiny image of its mean colour, so prune's solid-texture pass can fold
 * it into material factors. Returns the names of the flattened textures.
 */
export async function flattenNearSolidTextures(document, { tolerance = NEAR_SOLID_TOLERANCE } = {}) {
  const flattened = [];
  for (const texture of document.getRoot().listTextures()) {
    const image = texture.getImage();
    if (!image) continue;
    const { channels } = await sharp(image).stats();
    if (!channels.every(channel => channel.max - channel.min <= tolerance)) continue;
    const mean = channels.map(channel => Math.round(channel.mean));
    const pixel = Buffer.from(Array.from({ length: 16 }, () => mean).flat());
    texture
      .setImage(await sharp(pixel, { raw: { width: 4, height: 4, channels: mean.length } }).png().toBuffer())
      .setMimeType('image/png');
    flattened.push(texture.getName() || texture.getURI() || `texture ${flattened.length}`);
  }
  return flattened;
}

export async function optimizeGlbTextures({
  modelsDirectory = MODELS_DIRECTORY,
  targets = TEXTURE_TARGETS,
  dryRun = false,
} = {}) {
  const decoder = await draco3d.createDecoderModule({});
  const encoder = await draco3d.createEncoderModule({});
  const io = createGltfIO({ decoder, encoder }).setLogger(new Logger(Logger.Verbosity.WARN));
  const report = [];

  for (const target of targets) {
    const sourcePath = path.join(modelsDirectory, target.file);
    const sourceBytes = (await readFile(sourcePath)).byteLength;
    const document = await io.read(sourcePath);
    const entry = {
      source: path.relative(ROOT_DIR, sourcePath),
      sourceBytes,
      sourceTextures: document.getRoot().listTextures().length,
      sourceTextureBytes: textureBytes(document),
    };

    entry.removedNodes = removeHiddenNodes(document, target);
    entry.flattenedTextures = await flattenNearSolidTextures(document);
    await document.transform(
      // Keep empty leaf nodes and vertex attributes: runtime code binds nodes by
      // name, and this pass is about textures, not mesh layout.
      prune({
        propertyTypes: [
          PropertyType.MESH,
          PropertyType.PRIMITIVE,
          PropertyType.PRIMITIVE_TARGET,
          PropertyType.MATERIAL,
          PropertyType.TEXTURE,
          PropertyType.ACCESSOR,
        ],
        keepLeaves: true,
        keepAttributes: true,
        keepIndices: true,
        keepSolidTextures: false,
      }),
      textureCompress({
        encoder: sharp,
        targetFormat: 'webp',
        formats: /^image\/(png|jpeg)$/,
        slots: /^(?!normalTexture$).*/,
        quality: COLOR_WEBP_QUALITY,
        effort: 100,
      }),
      textureCompress({
        encoder: sharp,
        targetFormat: 'webp',
        formats: /^image\/(png|jpeg)$/,
        slots: /^normalTexture$/,
        nearLossless: true,
        quality: NORMAL_WEBP_QUALITY,
        effort: 100,
      }),
    );

    const usesDraco = document
      .getRoot()
      .listExtensionsUsed()
      .some(extension => extension.extensionName === KHRDracoMeshCompression.EXTENSION_NAME);
    if (usesDraco) {
      document
        .createExtension(KHRDracoMeshCompression)
        .setRequired(true)
        .setEncoderOptions({ method: KHRDracoMeshCompression.EncoderMethod.EDGEBREAKER });
    }

    const bytes = await io.writeBinary(document);
    entry.textures = document.getRoot().listTextures().length;
    entry.textureBytes = textureBytes(document);
    entry.bytes = bytes.byteLength;
    if (!dryRun) await writeFile(sourcePath, bytes);
    report.push(entry);
  }
  return report;
}

function formatBytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  for (const arg of args) {
    if (arg !== '--dry-run') throw new Error(`Unknown argument: ${arg}`);
  }
  const dryRun = args.includes('--dry-run');
  for (const entry of await optimizeGlbTextures({ dryRun })) {
    console.log(
      `${entry.source}: ${formatBytes(entry.sourceBytes)} -> ${formatBytes(entry.bytes)} ` +
      `(textures ${entry.sourceTextures} / ${formatBytes(entry.sourceTextureBytes)} -> ` +
      `${entry.textures} / ${formatBytes(entry.textureBytes)}; removed ${entry.removedNodes.length} hidden node(s), ` +
      `flattened ${entry.flattenedTextures.length} near-solid map(s))` +
      (dryRun ? ' (dry run)' : ''),
    );
  }
}
