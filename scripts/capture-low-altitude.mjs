// Hardware Chrome only. See docs/development/low-altitude-route.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { detectGpuAngle, withBrowserSession } from './lib/browserHarness.mjs';
import { imageryAt, route, timing } from './lib/lowAltitudeRoute.mjs';

const presets = ['high', 'balanced', 'performance', 'ultraLow'];
const qualities = process.env.QUALITY ? [process.env.QUALITY] : presets;
assert(qualities.every(q => presets.includes(q)), 'Unknown QUALITY');
assert(['d3d11', 'vulkan', 'metal', 'gl'].includes(detectGpuAngle()), 'Set hardware GPU_ANGLE');
const out = process.env.OUTPUT || '.cache/low-altitude';
const repeats = Number(process.env.REPEATS ?? 3);
assert(Number.isInteger(repeats) && repeats >= 1 && repeats <= 10, 'Invalid REPEATS');
await mkdir(out, { recursive: true });
const save = (name, data) => writeFile(out + '/' + name + '.json', JSON.stringify(data, null, 2));

// The simulator owns the only animation clock. Drive a camera survey, with physics
// frozen, in the isolated test page. Sampling is tied to actual scene draws.
async function install({ route, quality }) {
  const s = window.simulator;
  if (s.multiplayer?.active || s.activeAirport !== 'incheon' || s.currentAircraftId !== 'C172'
      || s.renderQuality !== quality || s.gameFlow.state !== 'flight') throw Error('Wrong flight configuration');
  s.freezePhysics = true;
  s.performanceTelemetryEnabled = false;
  s.cameraSystem.setMode(1, true);
  s.linearVelocity.set(0, 0, 0);
  await s.sky.cloudLayer.densityReady;
  const gl = s.renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const render = s.renderScene.bind(s);
  const update = s.cameraSystem.update.bind(s.cameraSystem);
  let position, measuring = false, times = [], queries = [], draws = 0;
  const move = point => {
    position = point;
    s.position.set(...point);
  };
  move(route[0]);
  s.cameraSystem.update = (...args) => {
    update(...args);
    const [x, y, z] = position;
    const c = s.camera;
    c.position.set(x, y, z);
    c.up.set(0, 1, 0);
    c.lookAt(x + 1, y - Math.SQRT2 * Math.tan(5 * Math.PI / 180), z - 1);
    c.fov = 60;
    c.updateProjectionMatrix();
    c.updateMatrixWorld(true);
  };
  s.renderScene = () => {
    s.aircraft.group.visible = false;
    draws++;
    if (measuring) times.push(performance.now());
    const query = measuring && ext && gl.createQuery();
    if (query) gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    render();
    if (query) {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      queries.push(query);
    }
  };
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const world = s.currentTerrain.openWorld;
  const probe = () => {
    const [x, y, z] = position;
    const tiles = [];
    for (const dx of [-500, 0, 500]) for (const dz of [-500, 0, 500]) {
      tiles.push(window.imageryAt(world, x + dx, z + dz));
    }
    const loaded = layer => layer ? [...layer.tiles.values()].filter(Boolean).length : null;
    return { position, agl: y - s.currentTerrain.getHeight(x, z), tiles,
      roadTiles: loaded(s.geographicRoadLayer), greenTiles: loaded(s.geographicGreenLayer),
      calls: s.renderer.info.render.calls };
  };
  window.survey = {
    async image() {
      await frame();
      return s.renderer.domElement.toDataURL('image/png').split(',')[1];
    },
    async point({ index, hour }) {
      move(route[index]);
      if (!index) s.setTimeOfDay(hour, { persist: false, userChoice: false });
      const before = draws;
      const start = performance.now();
      do {
        await frame();
      } while (draws - before < 3 || (performance.now() - start < (index === 0 ? 12000 : 1000)
        && !probe().tiles.every(t => t.ready)));
      if (gl.isContextLost() || s.browserBackgrounded) throw Error('Inactive renderer');
      return { ...probe(), sun: s.sky.sunPosition.toArray(), waitMs: performance.now() - start };
    },
    async run() {
      move(route[0]);
      for (let i = 0; i < 10; i++) await frame();
      const start = s.totalSimTime;
      times = [];
      queries = [];
      if (ext) gl.getParameter(ext.GPU_DISJOINT_EXT);
      measuring = true;
      for (let i = 0; i <= 120; i++) {
        const k = Math.min(11, Math.floor(i / 10));
        move(route[k].map((v, j) => v + (route[k + 1][j] - v) * (i / 10 - k)));
        await frame();
      }
      measuring = false;
      const elapsed = s.totalSimTime - start;
      const available = q => gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE);
      for (let i = 0; i < 30 && !queries.every(available); i++) await frame();
      const valid = ext && !gl.getParameter(ext.GPU_DISJOINT_EXT)
        && queries.length === times.length && queries.every(available);
      const gpu = valid ? queries.map(q => gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6) : [];
      queries.forEach(q => gl.deleteQuery(q));
      return { elapsed, gpu, intervals: times.slice(1).map((t, i) => t - times[i]) };
    },
  };
  return { buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
    logDepth: s.renderer.capabilities.logarithmicDepthBuffer,
    imageryHost: new URL(world.imageryCache.urlTemplate, location.href).hostname,
    clouds: s.sky.cloudLayer.visible, timer: Boolean(ext) };
}

async function capture({ origin, send, evaluate, delay, exceptions, consoleMessages, cdpPort }) {
  execFileSync(process.execPath, ['scripts/verify-browser-gpu.mjs', 'http://127.0.0.1:' + cdpPort],
    { env: { ...process.env, GPU_REPORT: out + '/gpu.json' }, stdio: 'inherit', timeout: 30000 });
  for (const quality of qualities) {
    const url = origin + '/?terrain=incheon&aircraft=C172&scenario=runway&fly=1&telemetry=0&quality=' + quality;
    await send('Page.navigate', { url });
    await send('Page.bringToFront');
    const deadline = Date.now() + 60000;
    let state;
    do {
      await delay(500);
      state = await evaluate(() => {
        const s = window.simulator;
        return { ready: s?.startupReady, airport: s?.activeAirport, aircraft: s?.currentAircraftId,
          flow: s?.gameFlow.state, quality: s?.renderQuality, terrain: !!s?.currentTerrain?.openWorld,
          hidden: document.hidden, focused: document.hasFocus(), background: s?.browserBackgrounded,
          time: s?.totalSimTime };
      });
    } while (Date.now() < deadline && !(state.ready && state.terrain && state.flow === 'flight' && state.quality === quality));
    console.log(state);
    assert(state.ready && state.terrain && !state.background, 'Simulator unavailable');
    await evaluate('window.imageryAt = ' + imageryAt.toString() + '; true');
    const config = await evaluate(install, { route, quality });
    console.log(config);
    await evaluate(() => window.survey.point({ index: 0, hour: 12 }));
    const warmup = await evaluate(() => window.survey.run());
    assert(warmup.elapsed > 0, 'Simulation clock stopped');
    for (const hour of [12, 17.5]) {
      const name = quality + '-' + hour;
      const points = [];
      for (const index of route.keys()) {
        points.push(await evaluate(arg => window.survey.point(arg), { index, hour }));
        if ([4, 5, 6].includes(index)) {
          const image = await evaluate(() => window.survey.image());
          await writeFile(out + '/' + name + '-' + index + '.png', Buffer.from(image, 'base64'));
        }
      }
      const runs = [];
      for (let i = 0; i < repeats; i++) {
        const { elapsed, intervals, gpu } = await evaluate(() => window.survey.run());
        assert(elapsed > 0 && intervals.length === 120, 'Incomplete route');
        runs.push({ elapsed, frameMs: timing(intervals), gpuMs: gpu.length ? timing(gpu) : null });
      }
      const samples = points.flatMap(p => p.tiles);
      const coverage = samples.filter(t => t.ready).length / samples.length;
      const errors = consoleMessages.filter(m => m.type === 'error').map(m => m.args[0]?.value);
      const report = { quality, hour, config, state, points, coverage, runs, errors, exceptions };
      await save(name, report);
      console.log(name, coverage, JSON.stringify(runs), errors, exceptions);
      assert(!exceptions.length && !errors.length, 'Browser error');
    }
  }
}

const server = await createServer({ root: process.env.FLIGHT_ROOT, server: { host: '127.0.0.1', port: 0 } });
try {
  await server.listen();
  await withBrowserSession({ origin: server.resolvedUrls.local[0].replace(/\/$/, ''),
    width: 1600, height: 900, timeoutMs: 20000 }, capture);
} finally {
  await server.close();
}
