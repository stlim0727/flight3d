// Packs the CC0 ground-layer scans (#1319) into the two images the terrain
// shader loads. See public/textures/terrain/README.md for sources and format.
//
// Usage: download the files listed in public/textures/terrain/sources.json into
// a directory, then
//   SRC_DIR=<that directory> node scripts/pack-terrain-ground-layers.mjs
// The script checks every source against its recorded MD5 before packing.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import jpeg from 'jpeg-js';
import { encodePng } from './lib/png.mjs';

const OUT_DIR = resolve('public/textures/terrain');
const SRC_DIR = process.env.SRC_DIR;
if (!SRC_DIR) throw new Error('Set SRC_DIR to the directory holding the downloaded source JPEGs.');

const SIZE = 512;
/** Relative brightness deviation stored at byte 0 / 255 (here −100 % / +100 %). */
const LUMINANCE_RANGE = 1;

const sources = JSON.parse(await readFile(resolve(OUT_DIR, 'sources.json'), 'utf8'));

async function load(entry) {
  const bytes = await readFile(resolve(SRC_DIR, entry.source.split('/').pop()));
  const md5 = createHash('md5').update(bytes).digest('hex');
  if (md5 !== entry.md5) throw new Error(`${entry.source}: MD5 ${md5} does not match ${entry.md5}`);
  const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  if (image.width !== SIZE * 2 || image.height !== SIZE * 2) throw new Error(`${entry.source}: expected 1K`);
  return image;
}

const srgbToLinear = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * 2×2 box filter to 512 px, flipping rows so that row 0 is the bottom of the
 * image: texture v then grows toward the image's top, the +Y of an OpenGL normal map.
 * The filter keeps the scans seamless because 1024 is even.
 */
function downsample(image, channel) {
  const out = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let sum = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          sum += channel(image.data, ((2 * y + dy) * image.width + 2 * x + dx) * 4);
        }
      }
      out[(SIZE - 1 - y) * SIZE + x] = sum / 4;
    }
  }
  return out;
}

const percentile = (values, p) => {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
};
const toByte = value => Math.max(0, Math.min(255, Math.round(value)));

function packLayer(diffuse, normal, height) {
  // Linear luminance as a deviation from the layer's mean: colour stays the satellite's.
  const luminance = downsample(diffuse, (d, i) => (
    0.2126 * srgbToLinear(d[i] / 255) + 0.7152 * srgbToLinear(d[i + 1] / 255) + 0.0722 * srgbToLinear(d[i + 2] / 255)));
  const mean = luminance.reduce((a, b) => a + b, 0) / luminance.length;
  const brightness = new Uint8Array(luminance.length);
  for (let i = 0; i < luminance.length; i++) {
    const deviation = Math.max(-1, Math.min(1, (luminance[i] / mean - 1) / LUMINANCE_RANGE));
    brightness[i] = toByte(127.5 + 127.5 * deviation);
  }
  // Clamping moves the mean a little; put it back on 127.5 so mips fade to no change.
  const shift = 127.5 - brightness.reduce((a, b) => a + b, 0) / brightness.length;
  for (let i = 0; i < brightness.length; i++) brightness[i] = toByte(brightness[i] + shift);

  // Height stretched over 0..255 between its 0.5th and 99.5th percentiles.
  const raw = downsample(height, (d, i) => d[i]);
  const low = percentile(raw, 0.005);
  const high = percentile(raw, 0.995);
  const heightBytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) heightBytes[i] = toByte(255 * (raw[i] - low) / Math.max(high - low, 1));

  // OpenGL tangent normals, averaged and renormalised; only x and y are stored.
  // The mean slope is removed so a tiled layer does not tilt the whole surface.
  const nx = downsample(normal, (d, i) => d[i] / 127.5 - 1);
  const ny = downsample(normal, (d, i) => d[i + 1] / 127.5 - 1);
  const nz = downsample(normal, (d, i) => Math.max(d[i + 2] / 127.5 - 1, 0.05));
  let meanSx = 0, meanSy = 0;
  for (let i = 0; i < raw.length; i++) {
    meanSx += nx[i] / nz[i];
    meanSy += ny[i] / nz[i];
  }
  meanSx /= raw.length;
  meanSy /= raw.length;
  const normalBytes = new Uint8Array(raw.length * 2);
  for (let i = 0; i < raw.length; i++) {
    const x = nx[i] / nz[i] - meanSx;
    const y = ny[i] / nz[i] - meanSy;
    const length = Math.hypot(x, y, 1);
    normalBytes[2 * i] = toByte(127.5 + 127.5 * x / length);
    normalBytes[2 * i + 1] = toByte(127.5 + 127.5 * y / length);
  }
  return { brightness, height: heightBytes, normal: normalBytes };
}

const layerNames = [...new Set(sources.map(entry => entry.layer))];
const layers = [];
for (const layer of layerNames) {
  const entries = Object.fromEntries(sources.filter(entry => entry.layer === layer).map(entry => [entry.map, entry]));
  layers.push(packLayer(await load(entries.diffuse), await load(entries.normal), await load(entries.height)));
}

// Layers stacked vertically, layer 0 at the top of the image.
const pixels = SIZE * SIZE;
const surface = new Uint8Array(pixels * layers.length * 3);
const relief = new Uint8Array(pixels * layers.length);
layers.forEach((layer, index) => {
  for (let i = 0; i < pixels; i++) {
    const o = (index * pixels + i) * 3;
    surface[o] = layer.brightness[i];
    surface[o + 1] = layer.normal[2 * i];
    surface[o + 2] = layer.normal[2 * i + 1];
    relief[index * pixels + i] = layer.height[i];
  }
});
await writeFile(resolve(OUT_DIR, 'ground-layers-surface.png'),
  encodePng({ width: SIZE, height: SIZE * layers.length, channels: 3, data: surface }));
await writeFile(resolve(OUT_DIR, 'ground-layers-height.png'),
  encodePng({ width: SIZE, height: SIZE * layers.length, channels: 1, data: relief }));
console.log(`Packed ${layerNames.join(', ')} at ${SIZE} px into ${OUT_DIR}`);
