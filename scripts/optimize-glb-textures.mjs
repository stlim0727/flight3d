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
// Nodes, node names, materials, animations and vertex attributes stay intact.
// Draco compression is re-applied when the source used it, and added when the
// target sets `draco: true` (the F-16 shipped 2.7 MB of uncompressed geometry;
// src/aircraft/F16.js loads it with a DRACOLoader). Already-WebP images are
// skipped, so a second run only re-encodes geometry. The original sources remain
// in git history (e.g. `git show 6dc9d814:public/models/c172.glb`,
// `git show 7d2ce050:public/models/f-16.glb`).
//
// Regenerate: npm run build:textures [-- --dry-run]
// KTX2 prototype (not shipped, see asset-lod.md):
//   node scripts/optimize-glb-textures.mjs --format ktx2 --input <source.glb> --output <out.glb>
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Logger, PropertyType } from '@gltf-transform/core';
import { KHRDracoMeshCompression, KHRTextureBasisu } from '@gltf-transform/extensions';
import { getTextureColorSpace, listTextureSlots, prune, textureCompress } from '@gltf-transform/functions';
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

// KTX2 (KHR_texture_basisu) encoding, opt-in with --format ktx2. Colour, emissive
// and metal/roughness maps use ETC1S (BasisLZ) at the highest quality level;
// normal maps use UASTC + Zstandard, because ETC1S normal mode splits X/Y into
// RGB/A, which three.js normal mapping does not read. RDO beyond lambda 1 saved
// under 8% of the normal bytes while the 99.9th-percentile error grew from 7° to 31°.
export const KTX2_ETC1S_ARGS = ['--encode', 'basis-lz', '--qlevel', '255', '--clevel', '4'];
export const KTX2_UASTC_ARGS = ['--encode', 'uastc', '--uastc-quality', '2', '--uastc-rdo', '--uastc-rdo-l', '1', '--zstd', '18'];

export const TEXTURE_TARGETS = [
  {
    file: 'c172.glb',
    hiddenNodes: GROUND_ARTIFACT_NODES,
    hiddenMaterialMarkers: GROUND_ARTIFACT_MATERIALS,
  },
  { file: 'f-16.glb', draco: true },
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

const execFileAsync = promisify(execFile);

/** Locates the KTX-Software `ktx` CLI (KTX_CLI, PATH, or the default Windows install). */
export function findKtxCli() {
  if (process.env.KTX_CLI) return process.env.KTX_CLI;
  const windowsDefault = 'C:/Program Files/KTX-Software/bin/ktx.exe';
  return process.platform === 'win32' && existsSync(windowsDefault) ? windowsDefault : 'ktx';
}

/**
 * Re-encodes every PNG/JPEG texture as KTX2 with the `ktx create` CLI (ETC1S for
 * colour and data maps, UASTC for normal maps, full mip chains) and marks
 * KHR_texture_basisu as required. Returns per-texture codec choices.
 */
export async function encodeKtx2Textures(document, { ktx = findKtxCli() } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'flight3d-ktx2-'));
  const encoded = [];
  try {
    for (const [index, texture] of document.getRoot().listTextures().entries()) {
      if (!/^image\/(png|jpeg)$/.test(texture.getMimeType())) continue;
      const normal = listTextureSlots(texture).includes('normalTexture');
      const srgb = getTextureColorSpace(texture) === 'srgb';
      const image = sharp(Buffer.from(texture.getImage())).toColourspace('srgb');
      const { channels } = await image.clone().stats();
      const opaque = channels.length < 4 || channels[3].min === 255;
      const input = path.join(directory, `${index}.png`);
      const output = path.join(directory, `${index}.ktx2`);
      await (opaque ? image.removeAlpha() : image.ensureAlpha()).png().toFile(input);
      const format = `${opaque ? 'R8G8B8' : 'R8G8B8A8'}_${srgb ? 'SRGB' : 'UNORM'}`;
      await execFileAsync(ktx, [
        'create', '--format', format, '--assign-tf', srgb ? 'srgb' : 'linear', '--generate-mipmap',
        ...(normal ? KTX2_UASTC_ARGS : KTX2_ETC1S_ARGS), input, output,
      ]);
      texture.setImage(new Uint8Array(await readFile(output))).setMimeType('image/ktx2');
      encoded.push({ name: texture.getName(), codec: normal ? 'uastc' : 'etc1s', format });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  if (encoded.length) document.createExtension(KHRTextureBasisu).setRequired(true);
  return encoded;
}

const WEBP_TRANSFORMS = [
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
];

export async function optimizeGlbTextures({
  modelsDirectory = MODELS_DIRECTORY,
  targets = TEXTURE_TARGETS,
  format = 'webp',
  input = null,
  output = null,
  dryRun = false,
} = {}) {
  if (format !== 'webp' && format !== 'ktx2') throw new Error(`Unknown texture format: ${format}`);
  if ((input || output) && targets.length !== 1) throw new Error('--input/--output need exactly one target');
  const decoder = await draco3d.createDecoderModule({});
  const encoder = await draco3d.createEncoderModule({});
  const io = createGltfIO({ decoder, encoder }).setLogger(new Logger(Logger.Verbosity.WARN));
  const report = [];

  for (const target of targets) {
    const sourcePath = input ? path.resolve(input) : path.join(modelsDirectory, target.file);
    const outputPath = output ? path.resolve(output) : sourcePath;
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
      ...(format === 'webp' ? WEBP_TRANSFORMS : []),
    );
    entry.encodedTextures = format === 'ktx2' ? await encodeKtx2Textures(document) : [];

    const usesDraco = document
      .getRoot()
      .listExtensionsUsed()
      .some(extension => extension.extensionName === KHRDracoMeshCompression.EXTENSION_NAME);
    if (usesDraco || target.draco) {
      document
        .createExtension(KHRDracoMeshCompression)
        .setRequired(true)
        .setEncoderOptions({ method: KHRDracoMeshCompression.EncoderMethod.EDGEBREAKER });
    }

    const bytes = await io.writeBinary(document);
    entry.textures = document.getRoot().listTextures().length;
    entry.textureBytes = textureBytes(document);
    entry.bytes = bytes.byteLength;
    entry.output = path.relative(ROOT_DIR, outputPath);
    if (!dryRun) await writeFile(outputPath, bytes);
    report.push(entry);
  }
  return report;
}

function formatBytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = () => {
      const value = args[++i];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      return value;
    };
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--format') options.format = next();
    else if (arg === '--input') options.input = next();
    else if (arg === '--output') options.output = next();
    else throw new Error(`Unknown argument: ${arg}`);
  }
  const { dryRun } = options;
  for (const entry of await optimizeGlbTextures(options)) {
    console.log(
      `${entry.source} -> ${entry.output}: ${formatBytes(entry.sourceBytes)} -> ${formatBytes(entry.bytes)} ` +
      `(textures ${entry.sourceTextures} / ${formatBytes(entry.sourceTextureBytes)} -> ` +
      `${entry.textures} / ${formatBytes(entry.textureBytes)}; removed ${entry.removedNodes.length} hidden node(s), ` +
      `flattened ${entry.flattenedTextures.length} near-solid map(s))` +
      (dryRun ? ' (dry run)' : ''),
    );
  }
}
