import { createRequire } from 'node:module';
const require = createRequire(process.argv[2] + '/package.json');
const sharp = require('sharp');
const dir = new URL('./out/', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
// scene, left, top, width, height
const crops = [
  ['songdo-110', 120, 60, 720, 300],
  ['seongsan-100', 700, 60, 580, 660],
  ['seongsan-45', 780, 50, 500, 440],
];
for (const [scene, left, top, width, height] of crops) {
  const parts = await Promise.all(['base', 'final'].map(stage =>
    sharp(`${dir}${scene.replace(/-(\d+)$/, `-${stage}-$1`)}-1.png`).extract({ left, top, width, height }).png().toBuffer()));
  const gap = 8;
  await sharp({ create: { width: width * 2 + gap, height, channels: 3, background: '#ffffff' } })
    .composite([{ input: parts[0], left: 0, top: 0 }, { input: parts[1], left: width + gap, top: 0 }])
    .png().toFile(`${dir}crop-${scene}.png`);
  console.log('crop', scene);
}
