import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Document } from '@gltf-transform/core';
import sharp from 'sharp';
import { createGltfIO } from '../scripts/decimate-glb-assets.mjs';
import {
  MODELS_DIRECTORY,
  TEXTURE_TARGETS,
  findKtxCli,
  optimizeGlbTextures,
  removeHiddenNodes,
} from '../scripts/optimize-glb-textures.mjs';

// The glTF JSON chunk and the embedded images can be audited without a Draco decode.
async function readGlb(file) {
  const bytes = await readFile(file);
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8'));
  const binStart = 20 + jsonLength + 8;
  const images = (json.images ?? []).map(image => {
    const view = json.bufferViews[image.bufferView];
    const start = binStart + (view.byteOffset ?? 0);
    return { mimeType: image.mimeType, bytes: bytes.subarray(start, start + view.byteLength) };
  });
  return { json, images, byteLength: bytes.byteLength };
}

test('runtime C172 ships WebP textures only, with no single-colour maps', async () => {
  const { json, images, byteLength } = await readGlb(path.join(MODELS_DIRECTORY, 'c172.glb'));
  assert.ok(json.extensionsRequired.includes('EXT_texture_webp'));
  assert.ok(json.extensionsRequired.includes('KHR_draco_mesh_compression'));
  assert.ok(images.length > 0);
  for (const image of images) assert.equal(image.mimeType, 'image/webp');

  const textureBytes = images.reduce((sum, image) => sum + image.bytes.byteLength, 0);
  // Source asset: 28 PNG/JPEG maps, 6.85 MB of a 7.91 MB file.
  assert.ok(textureBytes < 2.5 * 1024 * 1024, `C172 textures are ${textureBytes} B`);
  assert.ok(byteLength < 4 * 1024 * 1024, `c172.glb is ${byteLength} B`);

  for (const [index, image] of images.entries()) {
    const { channels } = await sharp(image.bytes).stats();
    const solid = channels.every(channel => channel.max - channel.min <= 3);
    assert.ok(!solid, `image ${index} is a single colour and belongs in a material factor`);
  }
});

test('runtime C172 keeps the nodes and maps the loader and cockpit rely on', async () => {
  const { json } = await readGlb(path.join(MODELS_DIRECTORY, 'c172.glb'));
  const nodeNames = new Set(json.nodes.map(node => node.name));
  for (const name of ['Plane_16', 'Plane.011_13', 'Object_10', 'Object_4', 'Object_54']) {
    assert.ok(nodeNames.has(name), `${name} is missing`);
  }
  const materials = new Map(json.materials.map(material => [material.name, material]));
  for (const name of ['Body', 'Tyre', 'Screw', 'Front', 'Material.004']) {
    assert.ok(materials.get(name)?.normalTexture, `${name} lost its normal map`);
  }
  assert.ok(materials.get('Body').pbrMetallicRoughness.baseColorTexture, 'Body lost its livery');
  assert.ok(materials.get('Material.007').emissiveTexture, 'panel lost its emissive map');
});

test('runtime F-16 ships Draco geometry and WebP maps with its structure and license intact', async () => {
  const { json, images, byteLength } = await readGlb(path.join(MODELS_DIRECTORY, 'f-16.glb'));
  assert.ok(json.extensionsRequired.includes('EXT_texture_webp'));
  assert.ok(json.extensionsRequired.includes('KHR_draco_mesh_compression'));
  for (const image of images) assert.equal(image.mimeType, 'image/webp');
  // Source asset: 5.25 MB, of which 2.55 MB PNG maps and 2.7 MB raw geometry.
  assert.ok(byteLength < 1.5 * 1024 * 1024, `f-16.glb is ${byteLength} B`);

  const primitives = json.meshes.flatMap(mesh => mesh.primitives);
  assert.ok(primitives.every(primitive => primitive.extensions?.KHR_draco_mesh_compression));
  const triangles = primitives.reduce((sum, primitive) => sum + json.accessors[primitive.indices].count / 3, 0);
  assert.equal(triangles, 30272);

  const nodeNames = new Set(json.nodes.map(node => node.name));
  for (const name of ['F-16-airframe_0', 'F-16-canopy_1', 'F-16-cockpit_2', 'F-16-hud_3', 'F-16-landingOff_5',
    'F-16-landingOn_6', 'F-16-landingOnLight_7', 'Object_16']) {
    assert.ok(nodeNames.has(name), `${name} is missing`);
  }
  const airframe = json.materials.find(material => material.name === 'F-16-airframe');
  assert.ok(airframe.pbrMetallicRoughness.baseColorTexture && airframe.pbrMetallicRoughness.metallicRoughnessTexture);
  assert.ok(airframe.normalTexture);
  assert.equal(json.materials.find(material => material.name === 'Glass').alphaMode, 'BLEND');
  // CC BY-NC-SA attribution travels inside the file.
  assert.match(json.asset.extras.author, /^bohmerang /);
  assert.match(json.asset.extras.license, /CC-BY-NC-SA-4.0/);
});

test('re-running the optimizer leaves the shipped textures unchanged', async () => {
  const report = await optimizeGlbTextures({ dryRun: true });
  assert.deepEqual(report.map(entry => entry.output), TEXTURE_TARGETS.map(target => path.join('public', 'models', target.file)));
  for (const entry of report) {
    assert.deepEqual(entry.removedNodes, [], entry.source);
    assert.equal(entry.textures, entry.sourceTextures, entry.source);
    assert.equal(entry.textureBytes, entry.sourceTextureBytes, entry.source);
  }
});

test('removeHiddenNodes mirrors the loader rules', () => {
  const document = new Document();
  const scene = document.createScene();
  const buffer = document.createBuffer();
  const position = () => document.createAccessor().setType('VEC3').setArray(new Float32Array(9)).setBuffer(buffer);
  const primitive = material => document.createPrimitive().setAttribute('POSITION', position()).setMaterial(material);
  const airframe = document.createMaterial('Body');
  const pad = document.createMaterial('Concrete');

  const strap = document.createNode('Circle.002_32').setMesh(document.createMesh().addPrimitive(primitive(airframe)));
  strap.addChild(document.createNode('strap_child'));
  const padNode = document.createNode('Cube.010_50_renamed').setMesh(document.createMesh().addPrimitive(primitive(pad)));
  const mixedMesh = document.createMesh().addPrimitive(primitive(airframe)).addPrimitive(primitive(pad));
  const mixed = document.createNode('Fuselage').setMesh(mixedMesh);
  scene.addChild(strap).addChild(padNode).addChild(mixed);

  const removed = removeHiddenNodes(document, {
    hiddenNodes: new Set(['Circle002_32']),
    hiddenMaterialMarkers: ['Concrete'],
  });

  assert.deepEqual(removed.sort(), ['Circle.002_32', 'Cube.010_50_renamed', 'strap_child']);
  assert.equal(mixed.isDisposed(), false);
  assert.deepEqual(mixedMesh.listPrimitives().map(p => p.getMaterial().getName()), ['Body']);
});

test('optimizer converts a PNG map to WebP and folds a solid map into a factor', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'flight3d-textures-'));
  try {
    const document = new Document();
    document.createBuffer();
    const gradient = await sharp(Buffer.from(Array.from({ length: 64 * 64 * 3 }, (_, i) => (i * 7) % 256)), {
      raw: { width: 64, height: 64, channels: 3 },
    }).png().toBuffer();
    const solid = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 255, g: 128, b: 0 } } })
      .png()
      .toBuffer();
    const material = document.createMaterial('Panel')
      .setBaseColorTexture(document.createTexture('color').setImage(gradient).setMimeType('image/png'))
      .setMetallicRoughnessTexture(document.createTexture('mr').setImage(solid).setMimeType('image/png'));
    const accessor = document.createAccessor().setType('VEC3').setArray(new Float32Array(9));
    const mesh = document.createMesh().addPrimitive(document.createPrimitive().setAttribute('POSITION', accessor).setMaterial(material));
    document.createScene().addChild(document.createNode('Panel').setMesh(mesh));
    const io = createGltfIO();
    await io.write(path.join(directory, 'panel.glb'), document);

    const [entry] = await optimizeGlbTextures({ modelsDirectory: directory, targets: [{ file: 'panel.glb' }] });
    assert.equal(entry.textures, 1);

    const result = await io.read(path.join(directory, 'panel.glb'));
    const panel = result.getRoot().listMaterials()[0];
    assert.equal(panel.getBaseColorTexture().getMimeType(), 'image/webp');
    assert.equal(panel.getMetallicRoughnessTexture(), null);
    assert.ok(Math.abs(panel.getRoughnessFactor() - 128 / 255) < 0.02);
    assert.equal(panel.getMetallicFactor(), 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const ktxCli = findKtxCli();
const ktxAvailable = spawnSync(ktxCli, ['--version']).status === 0;

test('--format ktx2 writes ETC1S colour and UASTC normal maps from a separate input', {
  skip: ktxAvailable ? false : 'KTX-Software `ktx` CLI not installed (set KTX_CLI)',
}, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'flight3d-ktx2-'));
  try {
    const document = new Document();
    document.createBuffer();
    const noise = seed => sharp(Buffer.from(Array.from({ length: 64 * 64 * 3 }, (_, i) => (i * seed) % 256)), {
      raw: { width: 64, height: 64, channels: 3 },
    }).png().toBuffer();
    const material = document.createMaterial('Panel')
      .setBaseColorTexture(document.createTexture('color').setImage(await noise(7)).setMimeType('image/png'))
      .setNormalTexture(document.createTexture('normal').setImage(await noise(13)).setMimeType('image/png'));
    const accessor = document.createAccessor().setType('VEC3').setArray(new Float32Array(9));
    const mesh = document.createMesh().addPrimitive(document.createPrimitive().setAttribute('POSITION', accessor).setMaterial(material));
    document.createScene().addChild(document.createNode('Panel').setMesh(mesh));
    const io = createGltfIO();
    const input = path.join(directory, 'source.glb');
    const output = path.join(directory, 'panel.glb');
    await io.write(input, document);
    const sourceBytes = await readFile(input);

    const [entry] = await optimizeGlbTextures({ targets: [{ file: 'panel.glb' }], format: 'ktx2', input, output });
    assert.deepEqual(entry.encodedTextures.map(texture => [texture.name, texture.codec, texture.format]), [
      ['color', 'etc1s', 'R8G8B8_SRGB'],
      ['normal', 'uastc', 'R8G8B8_UNORM'],
    ]);
    assert.deepEqual(await readFile(input), sourceBytes, 'input must stay untouched');

    const { json, images } = await readGlb(output);
    assert.ok(json.extensionsRequired.includes('KHR_texture_basisu'));
    for (const image of images) {
      assert.equal(image.mimeType, 'image/ktx2');
      // KTX2 file identifier: «KTX 20»\r\n\x1A\n
      assert.deepEqual([...image.bytes.subarray(0, 12)], [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
