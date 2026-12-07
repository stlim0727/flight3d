// Measures how a Songdo tower and a Seongsan-ri house lose outline, window and
// roof detail with range, by day and night, in hardware Chrome.
//   GPU_ANGLE=d3d11|vulkan|metal [APP_URL=http://127.0.0.1:<vite>] node scripts/measure-building-detail-lod.mjs
// Writes .cache/building-detail-lod/{report.json,<sample>-<time>-<range>.png}.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { withBrowserSession } from './lib/browserHarness.mjs';
import { BUILDING_DETAIL_TIERS } from '../src/environment/GeographicBuildings.js';
import { localToWgs84 } from '../src/geospatial/TileCoordinateSystem.js';

assert.ok(['d3d11', 'vulkan', 'metal'].includes(process.env.GPU_ANGLE), 'Set GPU_ANGLE to a hardware backend');
const dir = resolve('.cache/building-detail-lod');
await mkdir(dir, { recursive: true });

// Songdo: the tallest flat roof within 700 m of the earlier comparison start,
// where the flight surface is above sea level. Seongsan-ri: the gabled house
// fixed in docs/development/songdo-seongsan-building-comparison.md.
const samples = [
  { name: 'songdo', latitude: 37.38820, longitude: 126.65464, pick: 'tallest' },
  { name: 'seongsan', latitude: 33.460995, longitude: 126.932201, pick: 'origin' },
];
// Horizontal range from the building. The camera approaches from the south on
// a 6 degree line above 30 m and aims at the middle of the facing wall.
const ranges = [80, 160, 320, 640, 1280, 2560, 5120];
const times = [['day', 12], ['night', 22]];
const tiers = BUILDING_DETAIL_TIERS.map(({ minHeight, minArea }) => ({ minHeight, minArea }));

async function settle(session, label) {
  const started = Date.now();
  let stable = 0;
  let status;
  while (Date.now() - started < 180000 && stable < 3) {
    await session.delay(1000);
    status = await session.evaluate(() => {
      const b = sim.geographicBuildingLayer;
      const t = sim.currentTerrain?.openWorld;
      return { tiles: b?.tiles.size ?? 0, loading: Boolean(!b || b.pending || b.pendingOverview || t?.pending.size
        || t?.pendingDetail || t?.pendingImagery || t?.pendingWater) };
    });
    stable = status.tiles > 0 && !status.loading ? stable + 1 : 0;
  }
  assert.equal(stable, 3, `${label}: streaming did not settle ${JSON.stringify(status)}`);
  return Date.now() - started;
}

// Runs in the page once per sample: choose the building and keep its outline.
function chooseBuilding({ pick, tiers }) {
  const layer = sim.geographicBuildingLayer;
  const inRing = (x, z, ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i];
      const [xj, zj] = ring[j];
      if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  };
  const colliders = new Set();
  for (const entry of layer.tiles.values()) {
    for (const cell of entry.collisionCells.values()) for (const collider of cell) colliders.add(collider);
  }
  const centre = ring => ring.reduce(([x, z], [px, pz]) => [x + px / ring.length, z + pz / ring.length], [0, 0]);
  const candidates = [...colliders].filter(({ rings }) => rings.length === 1);
  const building = pick === 'origin'
    ? candidates.find(({ rings }) => inRing(0, 0, rings[0]))
    : candidates.filter(({ rings, pitchedRoof }) => !pitchedRoof && Math.hypot(...centre(rings[0])) < 700)
      .sort((a, b) => (b.roof - b.low) - (a.roof - a.low))[0];
  if (!building) return null;
  const ring = building.rings[0];
  const area = Math.abs(ring.reduce((sum, [x, z], i) => {
    const [nx, nz] = ring[(i + 1) % ring.length];
    return sum + x * nz - nx * z;
  }, 0) / 2);
  const heightM = building.roof - building.low;
  const tier = tiers.findIndex(({ minHeight, minArea }) => heightM >= minHeight || area >= minArea);
  const [cx, cz] = centre(ring);
  // The wall facing the camera (+z, south) carries the facade patch.
  let wall = null;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let nx = (b[1] - a[1]) / length;
    let nz = (a[0] - b[0]) / length;
    const mx = (a[0] + b[0]) / 2;
    const mz = (a[1] + b[1]) / 2;
    if (inRing(mx + nx * 0.1, mz + nz * 0.1, ring)) {
      nx = -nx;
      nz = -nz;
    }
    const score = nz * length;
    if (!wall || score > wall.score) wall = { a, b, score, length };
  }
  window.__detailLodSample = {
    ring, low: building.low, roof: building.roof, eave: building.pitchedRoof?.eave ?? building.roof,
    gable: building.pitchedRoof?.shape === 'gabled', heightM, area, tier, cx, cz, wall,
  };
  return { cx, cz, heightM: +heightM.toFixed(1), area: Math.round(area), tier, gable: building.pitchedRoof?.shape === 'gabled',
    wallM: +wall.length.toFixed(1) };
}

// Runs in the page: place the camera, render, and measure the facade patch and outline crop.
function capture({ range, label }) {
  const sample = window.__detailLodSample;
  const Vector3 = sim.camera.position.constructor;
  const layer = sim.geographicBuildingLayer;
  const camera = sim.camera;
  const renderer = sim.renderer;
  const gl = renderer.getContext();
  const { width, height } = renderer.domElement;
  const focalPx = height / 2 / Math.tan(camera.fov * Math.PI / 360);
  const { ring, low, roof, eave, wall, cx, cz } = sample;
  const wallH = eave - low;
  const along = (t, y) => new Vector3(wall.a[0] + (wall.b[0] - wall.a[0]) * t, y,
    wall.a[1] + (wall.b[1] - wall.a[1]) * t);
  const patchLow = low + 0.15 * wallH;
  const patchHigh = low + Math.min(0.85 * wallH, 0.15 * wallH + 40);
  const patch = [along(0.25, patchLow), along(0.75, patchLow), along(0.25, patchHigh), along(0.75, patchHigh)];
  const target = along(0.5, (patchLow + patchHigh) / 2);
  const groundAtEye = sim.currentTerrain.getHeight(cx, cz + range);
  const eye = new Vector3(cx, (Number.isFinite(groundAtEye) ? groundAtEye : low) + 30
    + range * Math.tan(6 * Math.PI / 180), cz + range);
  const distance = eye.distanceTo(target);
  const outline = [];
  for (const [x, z] of ring) for (const y of [low, roof]) outline.push(new Vector3(x, y, z));
  const place = offsetPx => {
    camera.position.copy(eye);
    camera.lookAt(target);
    // Sub-pixel lateral jitter for the shimmer measurement.
    if (offsetPx) camera.position.x += offsetPx * distance / focalPx;
    camera.updateMatrixWorld();
  };
  const rect = (points, inset) => {
    const screen = points.map(point => point.clone().project(camera))
      .map(({ x, y }) => [(x + 1) / 2 * width, (1 - y) / 2 * height]);
    const left = Math.max(0, Math.floor(Math.min(...screen.map(([x]) => x))) + inset);
    const right = Math.min(width, Math.ceil(Math.max(...screen.map(([x]) => x))) - inset);
    const top = Math.max(0, Math.floor(Math.min(...screen.map(([, y]) => y))) + inset);
    const bottom = Math.min(height, Math.ceil(Math.max(...screen.map(([, y]) => y))) - inset);
    return { left, top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
  };
  const read = ({ left, top, w, h }) => {
    const pixels = new Uint8Array(w * h * 4);
    if (w && h) gl.readPixels(left, height - top - h, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  };
  const luminance = pixels => Float32Array.from({ length: pixels.length / 4 },
    (_, i) => 0.2126 * pixels[i * 4] + 0.7152 * pixels[i * 4 + 1] + 0.0722 * pixels[i * 4 + 2]);
  const visible = sim.aircraft.group.visible;
  const autoReset = renderer.info.autoReset;
  sim.aircraft.group.visible = false;
  renderer.info.autoReset = false;
  try {
    place(0);
    // Let tier fades and silhouette damping reach this camera before measuring.
    for (let i = 0; i < 90; i++) layer.update(sim.position, camera.position, sim.sky.sunPosition.y, 1 / 30, sim.renderQuality);
    renderer.info.reset();
    sim.renderStandardScene();
    const calls = renderer.info.render.calls;
    const triangles = renderer.info.render.triangles;
    const patchRect = rect(patch, 1);
    const crop = rect(outline, -2);
    const base = luminance(read(patchRect));
    const cropPixels = read(crop);
    const mean = base.reduce((sum, v) => sum + v, 0) / Math.max(1, base.length);
    const contrast = Math.sqrt(base.reduce((sum, v) => sum + (v - mean) ** 2, 0) / Math.max(1, base.length));
    let shimmer = 0;
    for (const offset of [0.25, 0.5, 0.75]) {
      place(offset);
      sim.renderStandardScene();
      const moved = luminance(read(patchRect));
      shimmer = Math.max(shimmer, moved.reduce((sum, v, i) => sum + Math.abs(v - base[i]), 0) / Math.max(1, base.length));
    }
    // Forward motion at 1.5 m per frame (90 m/s at 60 Hz): aliasing shows as the
    // facade patch's mean brightness beating against a smooth trend.
    const means = [];
    const forward = target.clone().sub(eye).normalize();
    for (let i = 0; i < 30; i++) {
      camera.position.copy(eye).addScaledVector(forward, -1.5 * i);
      camera.lookAt(target);
      camera.updateMatrixWorld();
      sim.renderStandardScene();
      const frame = luminance(read(rect(patch, 1)));
      means.push(frame.reduce((sum, v) => sum + v, 0) / Math.max(1, frame.length));
    }
    const n = means.length;
    const meanI = (n - 1) / 2;
    const meanY = means.reduce((sum, v) => sum + v, 0) / n;
    const slope = means.reduce((sum, v, i) => sum + (i - meanI) * (v - meanY), 0)
      / means.reduce((sum, _, i) => sum + (i - meanI) ** 2, 0);
    const flicker = Math.sqrt(means.reduce((sum, v, i) => sum + (v - meanY - slope * (i - meanI)) ** 2, 0) / n);
    const step = Math.max(...means.slice(1).map((v, i) => Math.abs(v - means[i])));
    place(0);
    sim.renderStandardScene();
    // Outline crop for the report, upscaled without smoothing to at least 160 px tall.
    const scale = Math.max(1, Math.min(8, Math.floor(160 / Math.max(1, crop.h))));
    const small = document.createElement('canvas');
    small.width = Math.max(1, crop.w);
    small.height = Math.max(1, crop.h);
    const image = new ImageData(small.width, small.height);
    for (let y = 0; y < crop.h; y++) {
      image.data.set(cropPixels.subarray((crop.h - 1 - y) * crop.w * 4, (crop.h - y) * crop.w * 4), y * crop.w * 4);
    }
    small.getContext('2d').putImageData(image, 0, 0);
    const canvas = document.createElement('canvas');
    canvas.width = small.width * scale;
    canvas.height = small.height * scale;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, canvas.width, canvas.height);
    const detailLoaded = [...layer.tiles.values()].some(entry => [...entry.collisionCells.values()]
      .some(cell => cell.some(collider => Math.abs(collider.rings[0][0][0] - ring[0][0]) < 0.01
        && Math.abs(collider.rings[0][0][1] - ring[0][1]) < 0.01)));
    const silhouettes = [...layer.overviewTiles.values()].filter(tile => tile?.silhouettes?.visible).length;
    return {
      label, range,
      slantM: Math.round(distance),
      cameraAglM: Math.round(eye.y - (Number.isFinite(groundAtEye) ? groundAtEye : low)),
      detailLoaded,
      tierDrawn: detailLoaded && [...layer.tiles.values()].some(entry => entry.tiers[sample.tier]?.visible),
      tierOpacity: +layer.tierMaterials[sample.tier].opacity.toFixed(2),
      silhouetteOpacity: +layer.silhouetteMaterial.opacity.toFixed(2),
      visibleSilhouetteTiles: silhouettes,
      pxPerM: +(focalPx / distance).toFixed(3),
      outlinePx: [crop.w, crop.h],
      patchPx: [patchRect.w, patchRect.h],
      meanLum: +mean.toFixed(1),
      contrast: +contrast.toFixed(2),
      shimmer: +shimmer.toFixed(2),
      flicker: +flicker.toFixed(2),
      maxFrameStep: +step.toFixed(2),
      calls, triangles,
      image: crop.w && crop.h ? canvas.toDataURL('image/png') : null,
    };
  } finally {
    renderer.info.autoReset = autoReset;
    sim.aircraft.group.visible = visible;
  }
}

async function frameTimes(session) {
  return session.evaluate(async () => {
    const frames = [];
    let previous = await new Promise(requestAnimationFrame);
    for (let i = 0; i < 90; i++) {
      const now = await new Promise(requestAnimationFrame);
      frames.push(now - previous);
      previous = now;
    }
    frames.sort((a, b) => a - b);
    return { medianMs: +frames[45].toFixed(2), p95Ms: +frames[85].toFixed(2) };
  });
}

const report = { started: new Date().toISOString(), ranges, samples: [] };
await withBrowserSession({
  origin: process.env.APP_URL, startVite: !process.env.APP_URL,
  path: `/?aircraft=C172&lat=${samples[0].latitude}&lon=${samples[0].longitude}&alt=300&heading=0&camera=chase&freeze=1`,
  width: 1280, height: 720, timeoutMs: 120000,
}, async session => {
  execFileSync(process.execPath, ['scripts/verify-browser-gpu.mjs', 'http://127.0.0.1:' + session.cdpPort],
    { stdio: 'inherit', timeout: 30000, env: { ...process.env, GPU_REPORT: resolve(dir, 'gpu.json') } });
  for (let i = 0; i < 240 && !await session.evaluate('Boolean(window.sim?.startupReady)'); i++) await session.delay(500);
  assert.ok(await session.evaluate('Boolean(window.sim?.startupReady)'), JSON.stringify(session.exceptions));
  report.renderer = await session.evaluate(() => {
    const gl = sim.renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return { renderer: info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL), quality: sim.renderQuality,
      size: [sim.renderer.domElement.width, sim.renderer.domElement.height] };
  });
  for (const sample of samples) {
    await session.evaluate(({ latitude, longitude }) => {
      sim.applyFixedPose({ lat: latitude, lon: longitude, alt: 300, heading: 0, camera: 'chase', freeze: true });
    }, sample);
    await settle(session, `${sample.name} origin`);
    const building = await session.evaluate(chooseBuilding, { pick: sample.pick, tiers });
    assert.ok(building, `${sample.name}: no building to measure`);
    const { latitude, longitude } = localToWgs84(building.cx, building.cz, sample);
    Object.assign(building, { latitude: +latitude.toFixed(6), longitude: +longitude.toFixed(6) });
    console.log(sample.name, JSON.stringify(building));
    const rows = [];
    for (const range of ranges) {
      // The aircraft sits at the camera point so streaming follows this view.
      await session.evaluate(({ range }) => {
        const { cx, cz, low } = window.__detailLodSample;
        const ground = sim.currentTerrain.getHeight(cx, cz + range);
        sim.position.set(cx, (Number.isFinite(ground) ? ground : low) + 30 + range * Math.tan(6 * Math.PI / 180), cz + range);
        sim.renderPose.reset(sim.position, sim.quaternion);
      }, { range });
      const settleMs = await settle(session, `${sample.name} ${range} m`);
      const frames = await frameTimes(session);
      for (const [time, hours] of times) {
        await session.evaluate(({ hours }) => sim.setTimeOfDay(hours, { persist: false, userChoice: false }), { hours });
        await session.delay(500);
        const result = await session.evaluate(capture, { range, label: `${sample.name}-${time}-${range}` });
        if (result.image) await writeFile(resolve(dir, `${result.label}.png`), Buffer.from(result.image.split(',')[1], 'base64'));
        delete result.image;
        rows.push({ ...result, time, settleMs, ...frames });
        console.log(JSON.stringify(rows.at(-1)));
      }
    }
    report.samples.push({ ...sample, building, rows });
  }
  await session.evaluate(() => sim.setTimeOfDay(12, { persist: false, userChoice: false }));
});
await writeFile(resolve(dir, 'report.json'), JSON.stringify(report, null, 2));
console.log('wrote', resolve(dir, 'report.json'));
