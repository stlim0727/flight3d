// Before/After capture for the Gwanggyo Lake Park water work (#1170, stage 1 #1442).
//
// Starts the existing `suwon` map cruise (about 3.5 km south-west of the lakes)
// in a hardware-GPU Chrome, freezes the aircraft, and renders three fixed views
// of the Woncheon and Sindae reservoirs (overhead, low oblique, surface skim).
// For each view it records CPU frame time, GPU render time
// (EXT_disjoint_timer_query), draw calls and triangles, and saves the canvas.
// It also samples the water level the flight model sees inside each reservoir:
// a lake should report one level, so the spread is the stage 2 target.
//
// Usage (Vite already running, e.g. `npm run dev -- --port 5317`):
//   APP_URL=http://127.0.0.1:5317 GPU_ANGLE=d3d11 node scripts/capture-gwanggyo-lake.mjs
// Optional: OUT_DIR, LABEL=before|after (subfolder), QUALITIES=balanced,high,
// VIEWS=overhead,oblique, RUNS=3 (repeat each measurement), SAMPLES=120, HOUR=15.
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { withBrowserSession, detectGpuAngle } from './lib/browserHarness.mjs';

const LABEL = process.env.LABEL || 'before';
const OUT_DIR = resolve(process.env.OUT_DIR || 'review-artifacts/gwanggyo-lake', LABEL);
const QUALITIES = (process.env.QUALITIES || 'balanced').split(',');
const VIEW_FILTER = process.env.VIEWS ? new Set(process.env.VIEWS.split(',')) : null;
const RUNS = Math.max(1, Number(process.env.RUNS || 3));
const SAMPLES = Number(process.env.SAMPLES || 120);
const HOUR = Number(process.env.HOUR || 15);
const WIDTH = 1600;
const HEIGHT = 900;
const SETTLE_TIMEOUT_MS = 180000;

// Overture base.pmtiles 2026-11-18 (OSM w480950645, r10744610): outer-ring
// bounding boxes, and the DEM water level estimated from the shore (#1442).
const RESERVOIRS = Object.freeze({
  woncheon: { name: '원천호수 (원천저수지)', south: 37.2759, west: 127.0600, north: 37.2857, east: 127.0653 },
  sindae: { name: '신대호수 (신대저수지)', south: 37.2836, west: 127.0690, north: 37.2935, east: 127.0780 },
});

// Eye and target as latitude, longitude, metres above sea level. Ground near
// the lakes is 40–65 m; Woncheon's water sits near 42 m and Sindae's near 54 m.
const VIEWS = Object.freeze({
  // Both outlines and the causeway between them, from ~650 m above the ground.
  overhead: { eye: [37.2700, 127.0560, 700], target: [37.2846, 127.0690, 50], fov: 60 },
  // Woncheon from the south-west, ~150 m above the ground: sky reflection and shoreline.
  oblique: { eye: [37.2735, 127.0570, 190], target: [37.2811, 127.0623, 42], fov: 60 },
  // Over Woncheon's southern water, ~25 m up, looking up the lake: ripples and a flat level.
  skim: { eye: [37.2772, 127.0614, 67], target: [37.2840, 127.0636, 42], fov: 60 },
});

if (detectGpuAngle() === 'swiftshader' && process.env.ALLOW_SOFTWARE_GPU !== '1') {
  throw new Error('Refusing software rendering. Set GPU_ANGLE (e.g. d3d11 or vulkan); see docs/development/browser-gpu.md.');
}

// Installed before the app loads: deterministic Math.random and a switchable
// requestAnimationFrame so the script can drive `simulator.animate()` itself.
const PRELUDE = `
  window.__nativeRAF = window.requestAnimationFrame.bind(window);
  window.__rafStub = false;
  window.requestAnimationFrame = cb => (window.__rafStub ? 0 : window.__nativeRAF(cb));
  let seed = 12345;
  Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
`;

// Runs in the page. Exposes window.__lake with the helpers used below.
async function installPageHelpers({ views, reservoirs }) {
  const s = window.simulator;
  const { projectToLocal } = await import('/src/geospatial/incheon.js');
  const gl = s.renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const frame = () => new Promise(r => window.__nativeRAF(r));
  const state = { camera: null, measure: false, queries: [] };
  s.performanceTelemetryEnabled = false;

  const local = ([latitude, longitude, altitude]) => {
    const [x, z] = projectToLocal(latitude, longitude);
    return [x, altitude, z];
  };
  const worldViews = Object.fromEntries(Object.entries(views).map(([name, view]) => [name, {
    position: local(view.eye), target: local(view.target), fov: view.fov,
  }]));

  const cameraUpdate = s.cameraSystem.update.bind(s.cameraSystem);
  s.cameraSystem.update = (...args) => {
    cameraUpdate(...args);
    const view = state.camera;
    if (!view) return;
    const cam = s.camera;
    cam.position.set(...view.position);
    cam.up.set(0, 1, 0);
    cam.lookAt(...view.target);
    cam.fov = view.fov;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
  };
  const renderScene = s.renderScene.bind(s);
  s.renderScene = () => {
    s.aircraft.group.visible = false;
    let query = null;
    if (state.measure && ext) {
      query = gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    }
    renderScene();
    if (query) {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      state.queries.push(query);
    }
  };

  const terrain = () => s.currentTerrain;
  const openWorld = () => terrain()?.openWorld;

  async function pump(count) {
    for (let i = 0; i < count; i++) {
      await frame();
      s.animate();
    }
  }

  function streamingIdle() {
    const ow = openWorld();
    if (!ow || !ow.tiles?.size) return false;
    if (ow.pending?.size || ow.pendingImagery || ow.pendingDetail || ow.pendingWater) return false;
    for (const [key, level] of ow.detailWanted ?? []) {
      const entry = ow.tiles.get(key);
      if (!entry || entry.detailLevel < level || entry.detail.blend.value < 1) return false;
    }
    return true;
  }

  async function settle(timeoutMs) {
    const start = performance.now();
    let idleFrames = 0;
    while (performance.now() - start < timeoutMs) {
      await pump(1);
      idleFrames = streamingIdle() ? idleFrames + 1 : 0;
      if (idleFrames >= 90) return { settled: true, ms: Math.round(performance.now() - start) };
    }
    return { settled: false, ms: Math.round(performance.now() - start) };
  }

  function setView(name) {
    const view = worldViews[name];
    state.camera = view;
    s.position.set(...view.position);
    s.linearVelocity.set(0, 0, 0);
    s.angularVelocity.set(0, 0, 0);
  }

  const stats = values => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const pick = p => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
    return { n: values.length, min: +sorted[0].toFixed(2), p10: +pick(0.1).toFixed(2),
      median: +pick(0.5).toFixed(2), p95: +pick(0.95).toFixed(2), max: +sorted.at(-1).toFixed(2) };
  };

  async function measure(samples) {
    await pump(30);
    state.queries = [];
    const cpu = [];
    const calls = [], triangles = [];
    s.renderer.info.autoReset = false;
    state.measure = true;
    try {
      for (let i = 0; i < samples; i++) {
        await frame();
        s.renderer.info.reset();
        const t0 = performance.now();
        s.animate();
        cpu.push(performance.now() - t0);
        calls.push(s.renderer.info.render.calls);
        triangles.push(s.renderer.info.render.triangles);
      }
    } finally {
      state.measure = false;
      s.renderer.info.autoReset = true;
    }
    const gpu = [];
    let disjoint = false;
    for (let tries = 0; tries < 120 && state.queries.length; tries++) {
      await frame();
      if (ext && gl.getParameter(ext.GPU_DISJOINT_EXT)) disjoint = true;
      state.queries = state.queries.filter(q => {
        if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return true;
        gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(q);
        return false;
      });
    }
    const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    return { gpuMs: stats(gpu), cpuFrameMs: stats(cpu), gpuDisjoint: disjoint,
      drawCalls: median(calls), triangles: median(triangles) };
  }

  // Water level the flight model reads (`getWaterLevel` where `isWater`) on a
  // 40 m grid inside each reservoir's bounding box. One lake should give one level.
  function waterSurvey() {
    const t = terrain();
    const result = {};
    for (const [id, box] of Object.entries(reservoirs)) {
      const [x0, , z0] = local([box.south, box.west, 0]);
      const [x1, , z1] = local([box.north, box.east, 0]);
      const levels = [], ground = [];
      for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x += 40) {
        for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z += 40) {
          if (!t.isWater?.(x, z)) continue;
          const level = t.getWaterLevel?.(x, z);
          if (Number.isFinite(level) && level > -1000) levels.push(level);
          ground.push(t.getHeight(x, z));
        }
      }
      const level = stats(levels);
      result[id] = { name: box.name, wetSamples: levels.length, waterLevelM: level,
        levelSpreadM: level ? +(level.max - level.min).toFixed(2) : null, groundM: stats(ground) };
    }
    return result;
  }

  function snapshot() {
    s.renderScene();
    return s.renderer.domElement.toDataURL('image/jpeg', 0.9);
  }

  window.__lake = { pump, settle, setView, measure, waterSurvey, snapshot };
  return {
    gpu: gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL),
    timerQuery: Boolean(ext),
    views: worldViews,
  };
}

const delay = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(evaluate, expression, tries = 480, ms = 500) {
  for (let i = 0; i < tries; i++) {
    if (await evaluate(expression).catch(() => false)) return true;
    await delay(ms);
  }
  return false;
}

await mkdir(OUT_DIR, { recursive: true });
const report = await withBrowserSession({
  origin: process.env.APP_URL || undefined,
  startVite: !process.env.APP_URL,
  width: WIDTH,
  height: HEIGHT,
  timeoutMs: SETTLE_TIMEOUT_MS * 4,
}, async ({ send, evaluate, origin, gpuAngle, exceptions, consoleMessages }) => {
  await send('Page.addScriptToEvaluateOnNewDocument', { source: PRELUDE });
  // Headless Chrome reports no window focus, and the simulator holds its first
  // frame (and so startup) while the browser looks backgrounded.
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Page.navigate', { url: `${origin}/` });
  if (!await waitFor(evaluate, 'Boolean(window.simulator?.startupReady)')) throw new Error('simulator did not boot');
  if (!await waitFor(evaluate, "Boolean(document.querySelector('#lobby-map-point option[value=\"suwon\"]'))")) {
    throw new Error('suwon is not in the lobby map points');
  }
  await evaluate(`(async () => {
    const s = window.simulator;
    s.setBrowserActive?.(true);
    s.demoDirector?.stop();
    const select = document.getElementById('lobby-map-point');
    select.value = 'suwon';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await s.fly();
  })()`);
  if (!await waitFor(evaluate, 'window.simulator.gameFlow.state === "flight" && !window.simulator.startingFlight')) {
    throw new Error('suwon cruise did not start');
  }
  await evaluate(`(async () => {
    const s = window.simulator;
    s.freezePhysics = true;
    s.cameraSystem.setMode(1);
    s.setTimeOfDay(${HOUR}, { persist: false, userChoice: false });
    window.__rafStub = true;
    await new Promise(r => setTimeout(r, 200));
  })()`);
  const env = await evaluate(`(${installPageHelpers})(${JSON.stringify({ views: VIEWS, reservoirs: RESERVOIRS })})`);
  console.log(`GPU: ${env.gpu} (angle=${gpuAngle}, timer query=${env.timerQuery})`);
  if (/swiftshader|llvmpipe|software/i.test(env.gpu)) throw new Error(`Software renderer detected: ${env.gpu}`);

  const viewNames = Object.keys(VIEWS).filter(name => !VIEW_FILTER || VIEW_FILTER.has(name));
  const results = [];
  let water = null;
  for (const quality of QUALITIES) {
    await evaluate(`window.simulator.setRenderQuality(${JSON.stringify(quality)})`);
    for (const name of viewNames) {
      await evaluate(`window.__lake.setView(${JSON.stringify(name)})`);
      const settle = await evaluate(`window.__lake.settle(${SETTLE_TIMEOUT_MS})`);
      water ??= await evaluate('window.__lake.waterSurvey()');
      const runs = [];
      for (let run = 0; run < RUNS; run++) runs.push(await evaluate(`window.__lake.measure(${SAMPLES})`));
      const image = await evaluate('window.__lake.snapshot()');
      const file = `${name}-${quality}.jpg`;
      await writeFile(resolve(OUT_DIR, file), Buffer.from(image.split(',')[1], 'base64'));
      results.push({ view: name, quality, settle, runs, file });
      const row = runs.map(r => `${r.cpuFrameMs?.median}/${r.cpuFrameMs?.p95}`).join(' ');
      const gpu = runs.map(r => `${r.gpuMs?.median ?? '-'}/${r.gpuMs?.p95 ?? '-'}`).join(' ');
      console.log(`${quality.padEnd(9)} ${name.padEnd(8)} cpu median/p95 ${row} ms | gpu ${gpu} ms | calls ${runs[0].drawCalls} | tris ${runs[0].triangles} | settled ${settle.settled} (${settle.ms} ms)`);
    }
  }
  for (const [id, lake] of Object.entries(water ?? {})) {
    console.log(`${id.padEnd(8)} wet samples ${lake.wetSamples} | water level ${JSON.stringify(lake.waterLevelM)} | spread ${lake.levelSpreadM} m`);
  }
  return {
    capturedAt: new Date().toISOString(),
    label: LABEL,
    gpu: env.gpu,
    gpuAngle,
    timerQuery: env.timerQuery,
    viewport: [WIDTH, HEIGHT],
    samplesPerRun: SAMPLES,
    runs: RUNS,
    timeOfDay: HOUR,
    views: Object.fromEntries(viewNames.map(name => [name, { ...VIEWS[name], local: env.views[name] }])),
    water,
    results,
    pageExceptions: exceptions.slice(0, 20),
    consoleErrors: consoleMessages.filter(message => message.type === 'error')
      .map(message => message.args.map(arg => arg.value ?? arg.description ?? '').join(' ').slice(0, 2000)).slice(0, 20),
  };
});

await writeFile(resolve(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(`Wrote ${resolve(OUT_DIR, 'report.json')}`);
