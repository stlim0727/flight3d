// Final check for the Gwanggyo lake water (#1170, stage 5 #1446).
//
// For each scene it renders one fixed view with a hardware GPU (CPU/GPU frame
// time, draw calls, triangles, image) and surveys a 60 m grid of water points
// in a box: the level the flight model reads (getWaterLevel), the height a bomb
// splashes at, the floor the camera keeps above, and whether checkWater calls a
// ditching at 0.2 m over that level and none at 3 m. Gwanggyo's two reservoirs
// show the lake behaviour; Sihwa (a mapped reservoir at sea level), the Incheon
// coast and Busan harbour guard the sea scenes against regressions.
//
// Usage (Vite already running on the tree under test):
//   APP_URL=http://127.0.0.1:5317 GPU_ANGLE=d3d11 LABEL=after node scripts/verify-gwanggyo-lake.mjs
// Optional: OUT_DIR, LABEL, SCENES=woncheon,sindae,sihwa,incheon,busan, RUNS=3, SAMPLES=120, HOUR=15.
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { withBrowserSession, detectGpuAngle } from './lib/browserHarness.mjs';

const LABEL = process.env.LABEL || 'verify';
const OUT_DIR = resolve(process.env.OUT_DIR || 'review-artifacts/gwanggyo-lake', LABEL);
const RUNS = Math.max(1, Number(process.env.RUNS || 3));
const SAMPLES = Number(process.env.SAMPLES || 120);
const HOUR = Number(process.env.HOUR || 15);
const WIDTH = 1600;
const HEIGHT = 900;
const SETTLE_TIMEOUT_MS = 180000;

// start: the lobby map point the scene is flown from. box: water survey bounds.
// eye/target: latitude, longitude, metres above sea level.
const SCENES = Object.freeze({
  woncheon: { start: 'suwon', box: { south: 37.2759, west: 127.0600, north: 37.2857, east: 127.0653 },
    eye: [37.2735, 127.0570, 190], target: [37.2811, 127.0623, 42] },
  sindae: { start: 'suwon', box: { south: 37.2836, west: 127.0690, north: 37.2935, east: 127.0780 },
    eye: [37.2790, 127.0660, 220], target: [37.2885, 127.0735, 54] },
  sihwa: { start: 'suwon', box: { south: 37.2900, west: 126.6600, north: 37.3150, east: 126.7300 },
    eye: [37.2600, 126.6400, 900], target: [37.3050, 126.7000, 0] },
  incheon: { start: 'suwon', box: { south: 37.4100, west: 126.5300, north: 37.4300, east: 126.5700 },
    eye: [37.3900, 126.5900, 700], target: [37.4300, 126.5400, 0] },
  busan: { start: 'busan', box: { south: 35.0850, west: 129.0450, north: 35.1000, east: 129.0700 },
    eye: [35.0700, 129.0300, 700], target: [35.0950, 129.0600, 0] },
});
const FILTER = process.env.SCENES ? new Set(process.env.SCENES.split(',')) : null;

if (detectGpuAngle() === 'swiftshader' && process.env.ALLOW_SOFTWARE_GPU !== '1') {
  throw new Error('Refusing software rendering. Set GPU_ANGLE (e.g. d3d11 or vulkan); see docs/development/browser-gpu.md.');
}

const PRELUDE = `
  window.__nativeRAF = window.requestAnimationFrame.bind(window);
  window.__rafStub = false;
  window.requestAnimationFrame = cb => (window.__rafStub ? 0 : window.__nativeRAF(cb));
  let seed = 12345;
  Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
`;

// Runs in the page: exposes window.__verify.
async function installVerify() {
  const s = window.simulator;
  const { projectToLocal } = await import('/src/geospatial/incheon.js');
  const gl = s.renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const frame = () => new Promise(r => window.__nativeRAF(r));
  const state = { view: null, measure: false, queries: [] };
  s.performanceTelemetryEnabled = false;
  const local = ([latitude, longitude, altitude]) => {
    const [x, z] = projectToLocal(latitude, longitude);
    return [x, altitude, z];
  };
  const cameraUpdate = s.cameraSystem.update.bind(s.cameraSystem);
  s.cameraSystem.update = (...args) => {
    cameraUpdate(...args);
    if (!state.view) return;
    const cam = s.camera;
    cam.position.set(...state.view.eye);
    cam.up.set(0, 1, 0);
    cam.lookAt(...state.view.target);
    cam.fov = 60;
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
  const pump = async count => {
    for (let i = 0; i < count; i++) {
      await frame();
      s.animate();
    }
  };
  const ow = () => s.currentTerrain?.openWorld;
  const idle = () => {
    const world = ow();
    if (!world?.tiles?.size) return false;
    if (world.pending?.size || world.pendingImagery || world.pendingDetail || world.pendingWater) return false;
    for (const [key, level] of world.detailWanted ?? []) {
      const entry = world.tiles.get(key);
      if (!entry || entry.detailLevel < level || entry.detail.blend.value < 1) return false;
    }
    return true;
  };
  const stats = values => {
    const finite = values.filter(Number.isFinite);
    if (!finite.length) return null;
    const sorted = [...finite].sort((a, b) => a - b);
    const pick = p => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
    return { n: sorted.length, min: +sorted[0].toFixed(2), median: +pick(0.5).toFixed(2),
      p95: +pick(0.95).toFixed(2), max: +sorted.at(-1).toFixed(2) };
  };

  async function setScene(scene) {
    state.view = { eye: local(scene.eye), target: local(scene.target) };
    s.position.set(...state.view.eye);
    s.linearVelocity.set(0, 0, 0);
    s.angularVelocity.set(0, 0, 0);
    const start = performance.now();
    let idleFrames = 0;
    while (performance.now() - start < 180000) {
      await pump(1);
      idleFrames = idle() ? idleFrames + 1 : 0;
      if (idleFrames >= 90) return { settled: true, ms: Math.round(performance.now() - start) };
    }
    return { settled: false, ms: Math.round(performance.now() - start) };
  }

  async function measure(samples) {
    await pump(30);
    state.queries = [];
    const cpu = [], calls = [], triangles = [];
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
    for (let tries = 0; tries < 120 && state.queries.length; tries++) {
      await frame();
      state.queries = state.queries.filter(q => {
        if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return true;
        gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(q);
        return false;
      });
    }
    const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    return { cpuMs: stats(cpu), gpuMs: stats(gpu), drawCalls: median(calls), triangles: median(triangles) };
  }

  // What each water-following system reads over the water in the box.
  function survey(box) {
    const terrain = s.currentTerrain;
    const [x0, , z0] = local([box.south, box.west, 0]);
    const [x1, , z1] = local([box.north, box.east, 0]);
    const point = (x, y, z) => ({ x, y, z, clone() { return { x: this.x, y: this.y, z: this.z }; } });
    const rows = [];
    const step = Math.max(60, Math.sqrt(Math.abs((x1 - x0) * (z1 - z0)) / 400));
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x += step) {
      for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z += step) {
        if (!terrain.isWater?.(x, z)) continue;
        const level = terrain.getWaterLevel?.(x, z) ?? 0;
        const bomb = s._bombWaterHeight?.(x, z);
        const cameraFloor = s.cameraSystem.queryGroundHeight?.(x, z);
        const ditch = s.collisionDetector?.checkWater(point(x, level + 0.2, z), [{ pos: point(x, level + 0.2, z) }], 40, -5);
        const above = s.collisionDetector?.checkWater(point(x, level + 3, z), [{ pos: point(x, level + 3, z) }], 40, -5);
        const lake = ow()?.lakes?.lakeAt?.(x, z);
        rows.push({ level, ground: terrain.getHeight(x, z), bomb, cameraFloor, ditch: Boolean(ditch), above: Boolean(above),
          lake: lake ? (lake.name ?? String(lake.id)) : null });
      }
    }
    const levels = rows.map(r => r.level);
    const byLake = {};
    for (const row of rows) if (row.lake) (byLake[row.lake] ??= []).push(row.level);
    return {
      waterPoints: rows.length,
      levelM: stats(levels),
      levelSpreadM: rows.length ? +(Math.max(...levels) - Math.min(...levels)).toFixed(2) : null,
      lakes: Object.fromEntries(Object.entries(byLake).map(([name, values]) => [name,
        { points: values.length, levelM: stats(values), spreadM: +(Math.max(...values) - Math.min(...values)).toFixed(2) }])),
      bombAtLevel: rows.filter(r => Number.isFinite(r.bomb) && Math.abs(r.bomb - r.level) < 0.01).length,
      bombMissing: rows.filter(r => !Number.isFinite(r.bomb)).length,
      cameraAtOrAboveLevel: rows.filter(r => r.cameraFloor >= r.level - 0.01).length,
      ditchAtLevel: rows.filter(r => r.ditch).length,
      noDitchAbove: rows.filter(r => !r.above).length,
      groundAboveLevel: rows.filter(r => r.ground > r.level + 0.01).length,
    };
  }

  function snapshot() {
    s.renderScene();
    return s.renderer.domElement.toDataURL('image/jpeg', 0.9);
  }

  window.__verify = { setScene, measure, survey, snapshot };
  return {
    gpu: gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL),
    timerQuery: Boolean(ext),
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
const sceneNames = Object.keys(SCENES).filter(name => !FILTER || FILTER.has(name));
const starts = [...new Set(sceneNames.map(name => SCENES[name].start))];
const results = {};
let environment = null;
for (const start of starts) {
  const names = sceneNames.filter(name => SCENES[name].start === start);
  const session = await withBrowserSession({
    origin: process.env.APP_URL || undefined,
    startVite: !process.env.APP_URL,
    width: WIDTH,
    height: HEIGHT,
    timeoutMs: SETTLE_TIMEOUT_MS * (names.length + 2),
  }, async ({ send, evaluate, origin, gpuAngle, exceptions, consoleMessages }) => {
    await send('Page.addScriptToEvaluateOnNewDocument', { source: PRELUDE });
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Page.navigate', { url: `${origin}/` });
    if (!await waitFor(evaluate, 'Boolean(window.simulator?.startupReady)')) throw new Error('simulator did not boot');
    if (!await waitFor(evaluate, `Boolean(document.querySelector('#lobby-map-point option[value="${start}"]'))`)) {
      throw new Error(`${start} is not in the lobby map points`);
    }
    await evaluate(`(async () => {
      const s = window.simulator;
      s.setBrowserActive?.(true);
      s.demoDirector?.stop();
      const select = document.getElementById('lobby-map-point');
      select.value = ${JSON.stringify(start)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await s.fly();
    })()`);
    if (!await waitFor(evaluate, 'window.simulator.gameFlow.state === "flight" && !window.simulator.startingFlight')) {
      throw new Error(`${start} cruise did not start`);
    }
    await evaluate(`(async () => {
      const s = window.simulator;
      s.freezePhysics = true;
      s.cameraSystem.setMode(1);
      s.setTimeOfDay(${HOUR}, { persist: false, userChoice: false });
      window.__rafStub = true;
      await new Promise(r => setTimeout(r, 200));
    })()`);
    const env = await evaluate(`(${installVerify})()`);
    if (/swiftshader|llvmpipe|software/i.test(env.gpu)) throw new Error(`Software renderer detected: ${env.gpu}`);
    environment ??= { ...env, gpuAngle };
    const out = {};
    for (const name of names) {
      const settle = await evaluate(`window.__verify.setScene(${JSON.stringify(SCENES[name])})`);
      const water = await evaluate(`window.__verify.survey(${JSON.stringify(SCENES[name].box)})`);
      const runs = [];
      for (let run = 0; run < RUNS; run++) runs.push(await evaluate(`window.__verify.measure(${SAMPLES})`));
      const image = await evaluate('window.__verify.snapshot()');
      const file = `${name}.jpg`;
      await writeFile(resolve(OUT_DIR, file), Buffer.from(image.split(',')[1], 'base64'));
      out[name] = { settle, water, runs, file };
      console.log(`${name.padEnd(9)} gpu ${runs.map(r => `${r.gpuMs?.median ?? '-'}/${r.gpuMs?.p95 ?? '-'}`).join(' ')} | cpu ${runs.map(r => `${r.cpuMs?.median}/${r.cpuMs?.p95}`).join(' ')} | calls ${runs[0].drawCalls} | tris ${runs[0].triangles}`);
      console.log(`          water points ${water.waterPoints} | level ${JSON.stringify(water.levelM)} | lakes ${JSON.stringify(water.lakes)}`);
      console.log(`          bomb at level ${water.bombAtLevel} (missing ${water.bombMissing}) | camera >= level ${water.cameraAtOrAboveLevel} | ditch at level ${water.ditchAtLevel} | no ditch 3 m up ${water.noDitchAbove} | ground above level ${water.groundAboveLevel}`);
    }
    out.pageExceptions = exceptions.slice(0, 20);
    out.consoleErrors = consoleMessages.filter(message => message.type === 'error')
      .map(message => message.args.map(arg => arg.value ?? arg.description ?? '').join(' ').slice(0, 2000)).slice(0, 20);
    return out;
  });
  results[start] = session;
}

const report = { capturedAt: new Date().toISOString(), label: LABEL, viewport: [WIDTH, HEIGHT], runs: RUNS,
  samplesPerRun: SAMPLES, timeOfDay: HOUR, environment, scenes: SCENES, results };
await writeFile(resolve(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(`Wrote ${resolve(OUT_DIR, 'report.json')}`);
