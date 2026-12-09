// Approach-flight capture for the Gwanggyo lake water (#1170, stage 4 #1445).
//
// Starts the existing `suwon` cruise in a hardware-GPU Chrome, then flies the
// camera on a fixed path from ~24 km south-west at 3000 m (past the 20 km lake
// water range) down to the surface skim view over Woncheon while tiles stream
// in real time, after only PREROLL frames at the start. Every frame records
// CPU frame time, GPU time (EXT_disjoint_timer_query), streamed tile counts,
// the lake water meshes and their visibility, and each lake's level. The report
// lists level moves, water appearing or vanishing over a lake centre (flicker),
// and frame times on tile-entry frames against the rest. Each run reloads the
// page so streaming starts cold.
//
// Usage (Vite already running, e.g. `npm run dev -- --port 5317`):
//   APP_URL=http://127.0.0.1:5317 GPU_ANGLE=d3d11 node scripts/capture-gwanggyo-approach.mjs
// Optional: OUT_DIR, LABEL (subfolder), QUALITY=balanced, RUNS=2, FRAMES=1200,
// PREROLL=5 (frames at the start before flying), SHOT_EVERY=90 (frames between
// saved images, 0 for none), HOUR=15.
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { withBrowserSession, detectGpuAngle } from './lib/browserHarness.mjs';

const LABEL = process.env.LABEL || 'approach';
const OUT_DIR = resolve(process.env.OUT_DIR || 'review-artifacts/gwanggyo-lake', LABEL);
const QUALITY = process.env.QUALITY || 'balanced';
const RUNS = Math.max(1, Number(process.env.RUNS || 2));
const FRAMES = Math.max(60, Number(process.env.FRAMES || 1200));
const PREROLL = Math.max(1, Number(process.env.PREROLL || 5));
const SHOT_EVERY = Number(process.env.SHOT_EVERY ?? 90);
const HOUR = Number(process.env.HOUR || 15);
const WIDTH = 1600;
const HEIGHT = 900;

// Latitude, longitude, metres above sea level. The path ends on capture-gwanggyo-lake's skim view.
const PATH = Object.freeze({
  from: { eye: [37.1200, 126.8800, 3000], target: [37.2846, 127.0690, 50] },
  to: { eye: [37.2772, 127.0614, 67], target: [37.2840, 127.0636, 42] },
  fov: 60,
});
// Each reservoir's outer-ring bounding box (capture-gwanggyo-lake.mjs). The probe
// is a point of a 40 m grid in it that the lake registry places well inside the
// lake, found once the lake is known: water must not come and go over it.
const PROBES = Object.freeze({
  woncheon: { south: 37.2759, west: 127.0600, north: 37.2857, east: 127.0653 },
  sindae: { south: 37.2836, west: 127.0690, north: 37.2935, east: 127.0780 },
});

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

// Runs in the page: flies the path and returns the per-frame trace.
async function flyApproach({ path, probes, frames, preroll, shotEvery }) {
  const s = window.simulator;
  const { projectToLocal } = await import('/src/geospatial/incheon.js');
  const gl = s.renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const frame = () => new Promise(r => window.__nativeRAF(r));
  const local = ([latitude, longitude, altitude]) => {
    const [x, z] = projectToLocal(latitude, longitude);
    return [x, altitude, z];
  };
  const from = { eye: local(path.from.eye), target: local(path.from.target) };
  const to = { eye: local(path.to.eye), target: local(path.to.target) };
  const probeBoxes = Object.fromEntries(Object.entries(probes).map(([id, box]) => {
    const [x0, , z0] = local([box.south, box.west, 0]);
    const [x1, , z1] = local([box.north, box.east, 0]);
    return [id, [Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1)]];
  }));
  const probePoints = {};
  const findProbe = (id, lakes) => {
    const [minX, minZ, maxX, maxZ] = probeBoxes[id];
    // The lake covering most of the box, and a point of it well inside.
    const counts = new Map();
    for (let x = minX; x <= maxX; x += 40) {
      for (let z = minZ; z <= maxZ; z += 40) {
        const lake = lakes.lakeAt(x, z);
        if (lake) counts.set(lake, [...(counts.get(lake) ?? []), [x, z]]);
      }
    }
    const [lake, points] = [...counts].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
    if (!lake) return null;
    const inner = points.filter(([x, z]) => [[-40, 0], [40, 0], [0, -40], [0, 40]]
      .every(([dx, dz]) => lakes.lakeAt(x + dx, z + dz) === lake));
    const pool = inner.length ? inner : points;
    return pool[Math.floor(pool.length / 2)];
  };
  const view = { eye: [...from.eye], target: [...from.target] };
  s.performanceTelemetryEnabled = false;
  const cameraUpdate = s.cameraSystem.update.bind(s.cameraSystem);
  s.cameraSystem.update = (...args) => {
    cameraUpdate(...args);
    const cam = s.camera;
    cam.position.set(...view.eye);
    cam.up.set(0, 1, 0);
    cam.lookAt(...view.target);
    cam.fov = path.fov;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
  };
  const queries = [];
  const renderScene = s.renderScene.bind(s);
  let measuring = null;
  s.renderScene = () => {
    s.aircraft.group.visible = false;
    let query = null;
    if (measuring !== null && ext) {
      query = gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    }
    renderScene();
    if (query) {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      queries.push([measuring, query]);
    }
  };
  const place = t => {
    // Ease in and out so the descent slows over the water.
    const e = t * t * (3 - 2 * t);
    for (let i = 0; i < 3; i++) {
      view.eye[i] = from.eye[i] + (to.eye[i] - from.eye[i]) * e;
      view.target[i] = from.target[i] + (to.target[i] - from.target[i]) * e;
    }
    s.position.set(...view.eye);
    s.linearVelocity.set(0, 0, 0);
    s.angularVelocity.set(0, 0, 0);
  };

  // Start streaming at the first camera position, then fly while it streams.
  place(0);
  for (let i = 0; i < preroll; i++) {
    await frame();
    s.animate();
  }
  const trace = [];
  const shots = [];
  const ow = () => s.currentTerrain?.openWorld;
  const lakeState = () => {
    const world = ow();
    const water = world?.lakeWater;
    const levels = {};
    const shown = {};
    const distance = {};
    for (const id of Object.keys(probeBoxes)) {
      if (!probePoints[id] && world?.lakes) probePoints[id] = findProbe(id, world.lakes);
      if (!probePoints[id]) {
        levels[id] = null;
        shown[id] = false;
        distance[id] = null;
        continue;
      }
      const [x, z] = probePoints[id];
      distance[id] = Math.round(Math.hypot(view.eye[0] - x, view.eye[2] - z));
      const lake = world?.lakes?.lakeAt(x, z);
      levels[id] = lake?.level ?? null;
      let visible = false;
      if (lake && water) {
        for (const [key, tile] of water.tiles) {
          if (tile.mesh?.visible && lake.pieces.has(key)) { visible = true; break; }
        }
      }
      shown[id] = visible;
    }
    return { levels, shown, distance };
  };
  s.renderer.info.autoReset = false;
  for (let i = 0; i < frames; i++) {
    place(i / (frames - 1));
    await frame();
    s.renderer.info.reset();
    const world = ow();
    const builds = world?.lakeWater?.stats?.builds ?? 0;
    measuring = i;
    const t0 = performance.now();
    s.animate();
    const cpu = performance.now() - t0;
    measuring = null;
    const after = ow();
    const { levels, shown, distance } = lakeState();
    trace.push({
      frame: i,
      cpuMs: +cpu.toFixed(2),
      gpuMs: null,
      calls: s.renderer.info.render.calls,
      triangles: s.renderer.info.render.triangles,
      tiles: after?.tiles?.size ?? 0,
      pending: after?.pending?.size ?? 0,
      lakeMeshes: after?.lakeWater?.tiles.size ?? 0,
      lakeBuilds: (after?.lakeWater?.stats?.builds ?? 0) - builds,
      lakeSyncMs: +(after?.lakeWater?.stats?.lastSyncMs ?? 0).toFixed(2),
      levelMoves: after?.lakeWater?.stats?.levelMoves ?? 0,
      altitude: Math.round(view.eye[1]),
      levels,
      shown,
      distance,
    });
    if (shotEvery > 0 && i % shotEvery === shotEvery - 1) {
      shots.push({ frame: i, image: s.renderer.domElement.toDataURL('image/jpeg', 0.85) });
    }
  }
  s.renderer.info.autoReset = true;
  for (let tries = 0; tries < 240 && queries.length; tries++) {
    await frame();
    for (let q = queries.length - 1; q >= 0; q--) {
      const [index, query] = queries[q];
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) continue;
      trace[index].gpuMs = +(gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6).toFixed(2);
      gl.deleteQuery(query);
      queries.splice(q, 1);
    }
  }
  return {
    gpu: gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL),
    timerQuery: Boolean(ext),
    probes: probePoints,
    trace,
    shots,
  };
}

const stats = values => {
  const finite = values.filter(Number.isFinite);
  if (!finite.length) return null;
  const sorted = [...finite].sort((a, b) => a - b);
  const pick = p => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
  return { n: sorted.length, median: +pick(0.5).toFixed(2), p95: +pick(0.95).toFixed(2), max: +sorted.at(-1).toFixed(2) };
};

// Level moves, water vanishing over a lake once shown, and tile-entry frame cost.
function analyse(trace, shotEvery) {
  const entry = new Set();
  trace.forEach((row, i) => {
    const previous = trace[i - 1];
    if (previous && (row.tiles !== previous.tiles || row.lakeBuilds > 0)) {
      for (let k = Math.max(0, i - 1); k <= Math.min(trace.length - 1, i + 2); k++) entry.add(k);
    }
  });
  const shotFrames = new Set(shotEvery > 0 ? trace.filter(r => r.frame % shotEvery === shotEvery - 1).map(r => r.frame) : []);
  const timed = trace.filter(r => !shotFrames.has(r.frame));
  const levelChanges = [];
  const flicker = [];
  const firstShown = {};
  for (let i = 1; i < trace.length; i++) {
    for (const id of Object.keys(trace[i].levels)) {
      const before = trace[i - 1].levels[id], after = trace[i].levels[id];
      if (before !== null && after !== null && Math.abs(after - before) > 0.01) {
        levelChanges.push({ lake: id, frame: i, from: +before.toFixed(2), to: +after.toFixed(2) });
      }
      if (trace[i].shown[id] && firstShown[id] === undefined) {
        firstShown[id] = { frame: i, altitude: trace[i].altitude, distanceM: trace[i].distance[id] };
      }
      if (trace[i - 1].shown[id] && !trace[i].shown[id]) flicker.push({ lake: id, frame: i, altitude: trace[i].altitude });
    }
  }
  const pick = (rows, key) => stats(rows.map(r => r[key]));
  const entryRows = timed.filter(r => entry.has(r.frame));
  const steadyRows = timed.filter(r => !entry.has(r.frame));
  return {
    frames: trace.length,
    tileEntryFrames: entryRows.length,
    lakeBuilds: trace.reduce((sum, r) => sum + r.lakeBuilds, 0),
    lakeSyncMs: pick(trace.filter(r => r.lakeBuilds > 0), 'lakeSyncMs'),
    levelMovesUnderShownWater: trace.at(-1)?.levelMoves ?? 0,
    levelMovesDuringFlight: (trace.at(-1)?.levelMoves ?? 0) - (trace[0]?.levelMoves ?? 0),
    levelChanges,
    waterVanished: flicker,
    firstShown,
    cpu: { all: pick(timed, 'cpuMs'), tileEntry: pick(entryRows, 'cpuMs'), steady: pick(steadyRows, 'cpuMs') },
    gpu: { all: pick(timed, 'gpuMs'), tileEntry: pick(entryRows, 'gpuMs'), steady: pick(steadyRows, 'gpuMs') },
    finalDrawCalls: trace.at(-1)?.calls,
    finalTriangles: trace.at(-1)?.triangles,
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
const runs = [];
for (let run = 0; run < RUNS; run++) {
  const result = await withBrowserSession({
    origin: process.env.APP_URL || undefined,
    startVite: !process.env.APP_URL,
    width: WIDTH,
    height: HEIGHT,
    timeoutMs: 15 * 60 * 1000,
  }, async ({ send, evaluate, gpuAngle, origin, exceptions, consoleMessages }) => {
    await send('Page.addScriptToEvaluateOnNewDocument', { source: PRELUDE });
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
      s.setRenderQuality(${JSON.stringify(QUALITY)});
      window.__rafStub = true;
      await new Promise(r => setTimeout(r, 200));
    })()`);
    const flown = await evaluate(`(${flyApproach})(${JSON.stringify({ path: PATH, probes: PROBES, frames: FRAMES, preroll: PREROLL, shotEvery: SHOT_EVERY })})`);
    if (/swiftshader|llvmpipe|software/i.test(flown.gpu)) throw new Error(`Software renderer detected: ${flown.gpu}`);
    return {
      gpu: flown.gpu, gpuAngle, timerQuery: flown.timerQuery, probes: flown.probes, trace: flown.trace, shots: flown.shots,
      pageExceptions: exceptions.slice(0, 20),
      consoleErrors: consoleMessages.filter(message => message.type === 'error')
        .map(message => message.args.map(arg => arg.value ?? arg.description ?? '').join(' ').slice(0, 2000)).slice(0, 20),
    };
  });
  for (const shot of result.shots) {
    await writeFile(resolve(OUT_DIR, `run${run + 1}-frame${String(shot.frame).padStart(4, '0')}.jpg`),
      Buffer.from(shot.image.split(',')[1], 'base64'));
  }
  const summary = analyse(result.trace, SHOT_EVERY);
  console.log(`run ${run + 1}: ${result.gpu} | cpu ${JSON.stringify(summary.cpu)} | gpu ${JSON.stringify(summary.gpu)}`);
  console.log(`  tile-entry frames ${summary.tileEntryFrames} | level changes ${summary.levelChanges.length} | water vanished ${summary.waterVanished.length} | first shown ${JSON.stringify(summary.firstShown)}`);
  console.log(`  lake builds ${summary.lakeBuilds} | level moves in flight ${summary.levelMovesDuringFlight} | sync ${JSON.stringify(summary.lakeSyncMs)}`);
  await writeFile(resolve(OUT_DIR, `run${run + 1}-trace.json`), `${JSON.stringify(result.trace)}\n`);
  runs.push({ gpu: result.gpu, gpuAngle: result.gpuAngle, timerQuery: result.timerQuery, probes: result.probes, summary,
    pageExceptions: result.pageExceptions, consoleErrors: result.consoleErrors });
}

const report = { capturedAt: new Date().toISOString(), label: LABEL, quality: QUALITY, frames: FRAMES, preroll: PREROLL,
  viewport: [WIDTH, HEIGHT], timeOfDay: HOUR, path: PATH, probes: PROBES, runs };
await writeFile(resolve(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(`Wrote ${resolve(OUT_DIR, 'report.json')}`);
