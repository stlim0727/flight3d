// Baseline for the terrain material detail work (#1298, stage 0 #1317).
//
// Renders fixed Lukla RWY 06 approach views at each render-quality preset in a
// hardware-GPU headless Chrome, records GPU render time (EXT_disjoint_timer_query),
// CPU frame time and draw statistics, and saves the canvas of each view. It also
// determines which of the two coincident Lukla surfaces (the anchor DEM mesh and
// the streamed tile `localMesh`) actually reaches the screen.
//
// Usage (Vite already running, e.g. `npm run dev -- --port 5317`):
//   APP_URL=http://127.0.0.1:5317 CHROME_PATH=... GPU_ANGLE=d3d11 \
//     node scripts/capture-terrain-detail-baseline.mjs
// Optional: OUT_DIR, QUALITIES=high,balanced, VIEWS=approach-1km, SAMPLES=120,
// ENERGY=0 to skip the ground-layer detail energy check (#1319),
// SILHOUETTE_PATCH=0 to turn the near-camera silhouette patch off (#1321).
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { withBrowserSession, detectGpuAngle } from './lib/browserHarness.mjs';

const OUT_DIR = resolve(process.env.OUT_DIR || 'review-artifacts/terrain-detail-baseline');
const QUALITIES = (process.env.QUALITIES || 'high,balanced,performance,ultraLow').split(',');
const VIEW_FILTER = process.env.VIEWS ? new Set(process.env.VIEWS.split(',')) : null;
const SAMPLES = Number(process.env.SAMPLES || 120);
const WIDTH = 1600;
const HEIGHT = 900;
const SETTLE_TIMEOUT_MS = 180000;
// Quality changes are timed at this view (see switchQuality).
const SWITCH_VIEW = 'approach-1km';
const OVERLAP_VIEWS = new Set(['approach-1km', 'approach-300m', 'runway-aligned']);
const ENERGY = process.env.ENERGY !== '0';
const SILHOUETTE_PATCH_OFF = process.env.SILHOUETTE_PATCH === '0';
// The closest view keeps 12 m of clearance: the DEM query and the rendered surface differ by metres.
const ENERGY_DISTANCES_M = [20, 35, 250, 1000];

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

// Runs in the page. Exposes window.__tdb with the helpers used below.
function installPageHelpers() {
  const s = window.simulator;
  const gl = s.renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const frame = () => new Promise(r => window.__nativeRAF(r));
  const state = { camera: null, measure: false, queries: [] };
  s.performanceTelemetryEnabled = false;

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

  const surface = () => s.luklaTerrain;
  const openWorld = () => surface()?.openWorld;
  const height = (x, z) => surface().getHeight(x, z);

  async function pump(count) {
    for (let i = 0; i < count; i++) {
      await frame();
      s.animate();
    }
  }

  function streamingIdle() {
    const ow = openWorld();
    if (!ow || !ow.tiles.size) return false;
    if (ow.pending.size || ow.pendingImagery || ow.pendingDetail) return false;
    for (const [key, level] of ow.detailWanted) {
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

  function streamingSummary() {
    const ow = openWorld();
    if (!ow) return null;
    const levels = {};
    for (const entry of ow.tiles.values()) {
      if (!entry.baseMap) continue;
      levels[entry.detailLevel] = (levels[entry.detailLevel] ?? 0) + 1;
    }
    const tiles = [...ow.tiles.values()];
    const tileAt = (x, z) => {
      const t = ow.coordinate(x, z);
      const entry = ow.tiles.get(`${Math.floor(t.x)}/${Math.floor(t.y)}`);
      return entry ? { key: `${Math.floor(t.x)}/${Math.floor(t.y)}`, level: entry.baseMap ? entry.detailLevel : null } : null;
    };
    const rw = runwayFrame();
    return {
      cameraTile: tileAt(s.camera.position.x, s.camera.position.z),
      thresholdTile: tileAt(rw.threshold[0], rw.threshold[1]),
      tiles: ow.tiles.size,
      withImagery: tiles.filter(e => e.baseMap).length,
      imageryLevels: levels,
      localMeshes: tiles.filter(e => e.localMesh).length,
      visibleLocalMeshes: tiles.filter(e => e.localMesh?.visible).length,
      farTiles: ow.farTiles?.size ?? 0,
      silhouettePatch: ow.silhouettePatch ? {
        rect: ow.silhouettePatch.rect.key,
        vertices: ow.silhouettePatch.grid.vertexCount,
        triangles: tiles.reduce((sum, e) => sum + (e.patchMesh ? e.patchMesh.geometry.index.count / 3 : 0), 0),
        buildMs: +ow.silhouettePatch.buildMs.toFixed(1),
        anchorHole: s.luklaTerrain.mesh.material.userData?.anchorPatchHole?.value.z > 0,
      } : null,
    };
  }

  function runwayFrame() {
    const t = surface();
    const dir = [t.sin, -t.cos];
    const half = t.runway.lengthM / 2;
    const threshold = [-half * dir[0], -half * dir[1]];
    return { dir, threshold, elevation: t.runway.threshold06ElevationM, headingDeg: t.runway.headingDeg };
  }

  // Ridge silhouette: from a fixed point, pick the first azimuth whose
  // skyline sits 1.5–6 km away and 2–12° above the eye, so sky shows above it.
  function findSilhouette(eye) {
    const candidates = [];
    for (let az = 0; az < 360; az += 5) {
      const a = az * Math.PI / 180;
      const dx = Math.sin(a), dz = -Math.cos(a);
      let best = -Infinity, bestD = 0;
      for (let d = 200; d <= 15000; d += 50) {
        const angle = Math.atan2(height(eye[0] + dx * d, eye[2] + dz * d) - eye[1], d);
        if (angle > best) { best = angle; bestD = d; }
      }
      candidates.push({ az, angleDeg: best * 180 / Math.PI, distanceM: bestD, dx, dz });
    }
    const pick = candidates.find(c => c.distanceM >= 1500 && c.distanceM <= 6000 && c.angleDeg >= 2 && c.angleDeg <= 12)
      ?? candidates.reduce((a, b) => (Math.abs(b.angleDeg - 6) < Math.abs(a.angleDeg - 6) ? b : a));
    const pitch = (pick.angleDeg - 8) * Math.PI / 180;
    return {
      position: eye,
      target: [eye[0] + pick.dx * 1000, eye[1] + Math.tan(pitch) * 1000, eye[2] + pick.dz * 1000],
      fov: 60,
      silhouette: { azimuthDeg: pick.az, ridgeAngleDeg: +pick.angleDeg.toFixed(2), ridgeDistanceM: pick.distanceM },
    };
  }

  // Snowline (#1319): the nearest ground above 5300 m, seen from 600 m down the
  // slope and 150 m above it, so the ground layers are within their fade range.
  function findSnowline() {
    const rw = runwayFrame();
    for (let r = 2000; r <= 20000; r += 250) {
      for (let az = 0; az < 360; az += 5) {
        const a = az * Math.PI / 180;
        const x = rw.threshold[0] + Math.sin(a) * r;
        const z = rw.threshold[1] - Math.cos(a) * r;
        const y = height(x, z);
        if (!(y > 5300)) continue;
        const gx = height(x + 50, z) - height(x - 50, z);
        const gz = height(x, z + 50) - height(x, z - 50);
        const g = Math.hypot(gx, gz) || 1;
        const eye = [x - gx / g * 600, 0, z - gz / g * 600];
        eye[1] = Math.max(height(eye[0], eye[2]), y) + 150;
        return { position: eye, target: [x, y, z], fov: 60, snowline: { distanceM: r, azimuthDeg: az, altitudeM: Math.round(y) } };
      }
    }
    return null;
  }

  function views() {
    const rw = runwayFrame();
    const glide = Math.tan(4.28 * Math.PI / 180);
    const along = (m, y) => [rw.threshold[0] + rw.dir[0] * m, y, rw.threshold[1] + rw.dir[1] * m];
    const approach = distance => {
      const position = along(-distance, rw.elevation + distance * glide);
      const ground = height(position[0], position[2]);
      const clearance = position[1] - ground;
      if (clearance < 30) position[1] = ground + 30;
      return { position, target: along(0, rw.elevation), fov: 60, groundClearanceM: +(position[1] - ground).toFixed(1) };
    };
    // On the runway just past threshold 06: the terrain before it rises above
    // the threshold and would hide the runway from a camera short of it.
    const runwayEye = along(20, 0);
    runwayEye[1] = height(runwayEye[0], runwayEye[2]) + 12;
    const runwayTarget = along(450, 0);
    runwayTarget[1] = height(runwayTarget[0], runwayTarget[2]) + 2;
    const silhouetteEye = along(-1000, rw.elevation + 1000 * glide);
    const snowline = findSnowline();
    return {
      'approach-3km': approach(3000),
      'approach-1km': approach(1000),
      'approach-300m': approach(300),
      'runway-aligned': { position: runwayEye, target: runwayTarget, fov: 60 },
      'ridge-silhouette': findSilhouette(silhouetteEye),
      ...(snowline ? { snowline } : {}),
    };
  }

  function setView(view) {
    state.camera = view;
    s.position.set(...view.position);
    s.linearVelocity.set(0, 0, 0);
    s.angularVelocity.set(0, 0, 0);
  }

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
    const stats = values => {
      if (!values.length) return null;
      const sorted = [...values].sort((a, b) => a - b);
      const pick = p => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
      return { n: values.length, mean: +(values.reduce((a, b) => a + b, 0) / values.length).toFixed(2),
        median: +pick(0.5).toFixed(2), p95: +pick(0.95).toFixed(2), max: +sorted.at(-1).toFixed(2) };
    };
    return { gpuMs: stats(gpu), cpuFrameMs: stats(cpu), gpuDisjoint: disjoint,
      drawCalls: Math.round(calls.reduce((a, b) => a + b, 0) / calls.length),
      triangles: Math.round(triangles.reduce((a, b) => a + b, 0) / triangles.length) };
  }

  // What a 32 × 18 grid of view rays first hits: which surface, and for streamed
  // tiles which imagery level is applied there. Approximates the screen share.
  async function screenSurvey() {
    const THREE = await import('/node_modules/.vite/deps/three.js');
    const ow = openWorld();
    const owner = new Map();
    for (const entry of ow.tiles.values()) {
      owner.set(entry.mesh, { kind: 'streamed-tile', entry });
      if (entry.localMesh) owner.set(entry.localMesh, { kind: 'streamed-localMesh', entry });
      // Near-camera silhouette patch (#1321): the streamed localMesh at DEM resolution.
      if (entry.patchMesh) owner.set(entry.patchMesh, { kind: 'streamed-patch', entry });
    }
    owner.set(surface().mesh, { kind: 'anchor' });
    if (surface().localTerraceMesh) owner.set(surface().localTerraceMesh, { kind: 'anchor-terrace' });
    // The anchor discards fragments inside the patch, but rays still hit its triangles there.
    const hole = surface().mesh.material.userData?.anchorPatchHole?.value;
    const holeHides = h => {
      const kind = owner.get(h.object)?.kind;
      if (!hole || (kind !== 'anchor' && kind !== 'anchor-terrace')) return false;
      const p = surface().mesh.worldToLocal(h.point.clone());
      return p.x > hole.x && p.x < hole.z && p.z > hole.y && p.z < hole.w;
    };
    const shown = object => {
      for (let o = object; o; o = o.parent) if (!o.visible) return false;
      return true;
    };
    const label = object => {
      for (let o = object; o; o = o.parent) if (o.name) return o.name;
      return object.material?.type ?? object.type;
    };
    const raycaster = new THREE.Raycaster();
    const surfaces = {}, levels = {};
    let rays = 0;
    for (let gy = 0; gy < 18; gy++) {
      for (let gx = 0; gx < 32; gx++) {
        rays++;
        raycaster.setFromCamera(new THREE.Vector2((gx + 0.5) / 32 * 2 - 1, 1 - (gy + 0.5) / 18 * 2), s.camera);
        const hits = raycaster.intersectObjects(s.scene.children, true)
          .filter(h => h.object.isMesh && shown(h.object) && h.object.material?.visible !== false && !holeHides(h));
        const hit = hits[0];
        let kind = 'sky';
        if (hit) {
          // The anchor and the streamed localMesh coincide; report the streamed
          // surface (it wins most pixels, see overlap) and its imagery level.
          const coincident = hits.find(h => owner.get(h.object)?.kind === 'streamed-localMesh'
            && Math.abs(h.distance - hit.distance) < 0.5);
          const known = owner.get(coincident?.object ?? hit.object);
          kind = known?.kind ?? `other:${label(hit.object)}`;
          if (known?.entry) {
            const level = known.entry.baseMap ? `z${known.entry.detailLevel}` : 'no-imagery';
            levels[level] = (levels[level] ?? 0) + 1;
          }
        }
        surfaces[kind] = (surfaces[kind] ?? 0) + 1;
      }
    }
    return { rays, surfaces, streamedImageryLevels: levels };
  }

  function snapshot() {
    s.renderScene();
    return s.renderer.domElement.toDataURL('image/jpeg', 0.9);
  }

  // Which coincident Lukla surface is on screen: compare the normal frame with
  // frames where only the anchor mesh or only the streamed localMesh is drawn.
  function readFrame() {
    s.renderScene();
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const pixels = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  }
  // Ground-layer detail energy (#1319): one ground point 600 m short of and 400 m
  // beside threshold 06, viewed 35° down from each distance. Per distance, the mean
  // absolute luma change over the central ninth of the frame from the normal detail
  // (relief on vs off) and from the brightness layers (on vs off), and the change
  // of the mean luma the layers cause. A branch without these uniforms gets the
  // frames only, for comparison.
  async function detailEnergy(distances) {
    const grain = openWorld()?.grain;
    const switchable = Boolean(grain?.terrainDetailRelief && grain?.terrainDetailStrength);
    const rw = runwayFrame();
    const side = [-rw.dir[1], rw.dir[0]];
    const target = [rw.threshold[0] - rw.dir[0] * 600 + side[0] * 400, 0, rw.threshold[1] - rw.dir[1] * 600 + side[1] * 400];
    target[1] = height(target[0], target[2]);
    const pitch = 35 * Math.PI / 180;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const x0 = Math.floor(w / 3), y0 = Math.floor(h / 3), x1 = Math.floor(2 * w / 3), y1 = Math.floor(2 * h / 3);
    const luma = pixels => {
      const out = new Float32Array((x1 - x0) * (y1 - y0));
      let k = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          out[k++] = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
        }
      }
      return out;
    };
    const frame = (strength, relief) => {
      grain.terrainDetailStrength.value = strength;
      grain.terrainDetailRelief.value = relief;
      return luma(readFrame());
    };
    const meanAbs = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;
    const mean = a => a.reduce((sum, v) => sum + v, 0) / a.length;
    const rows = [];
    for (const distance of distances) {
      const eye = [target[0] - rw.dir[0] * distance * Math.cos(pitch), target[1] + distance * Math.sin(pitch),
        target[2] - rw.dir[1] * distance * Math.cos(pitch)];
      eye[1] = Math.max(eye[1], height(eye[0], eye[2]) + 12);
      setView({ position: eye, target, fov: 60 });
      const settled = await settle(60000);
      await pump(5);
      if (!switchable) {
        rows.push({ image: snapshot(), distanceM: distance, settled: settled.settled });
        continue;
      }
      const full = frame(1, 1), flat = frame(1, 0), plain = frame(0, 0);
      frame(1, 1);
      rows.push({
        image: snapshot(),
        distanceM: distance,
        settled: settled.settled,
        normalEnergy: +meanAbs(full, flat).toFixed(3),
        brightnessEnergy: +meanAbs(flat, plain).toFixed(3),
        meanLumaShift: +((mean(flat) - mean(plain)) / Math.max(mean(plain), 1e-3)).toFixed(4),
      });
    }
    const near = rows[0].normalEnergy;
    const far = rows[rows.length - 1].normalEnergy;
    return { target, pitchDeg: 35, rows, farToNearNormalEnergy: near > 0 ? +(far / near).toFixed(3) : null };
  }

  async function overlap() {
    const ow = openWorld();
    const anchor = surface().material;
    // Streamed surfaces: each tile's localMesh and, since #1321, its silhouette patch mesh.
    const locals = [...ow.tiles.values()].flatMap(e => [e.localMesh, e.patchMesh]).filter(Boolean);
    const shown = locals.filter(m => m.visible);
    const both = readFrame();
    const prev = { colorWrite: anchor.colorWrite, depthWrite: anchor.depthWrite };
    anchor.colorWrite = false; anchor.depthWrite = false;
    const localOnly = readFrame();
    anchor.colorWrite = prev.colorWrite; anchor.depthWrite = prev.depthWrite;
    // The anchor-only frame needs the anchor drawn everywhere, so lift its patch hole
    // (#1321) while the streamed meshes are hidden, then restore it.
    const hole = ow.anchorHole?.value;
    const holeValue = hole?.toArray();
    for (const m of shown) m.visible = false;
    hole?.set(0, 0, -1, -1);
    const anchorOnly = readFrame();
    if (hole) hole.fromArray(holeValue);
    for (const m of shown) m.visible = true;
    const both2 = readFrame();
    const tol = 6;
    const close = (a, b, i) => Math.abs(a[i] - b[i]) <= tol && Math.abs(a[i + 1] - b[i + 1]) <= tol && Math.abs(a[i + 2] - b[i + 2]) <= tol;
    const counts = { localWins: 0, anchorWins: 0, identical: 0, neither: 0, unstable: 0 };
    let terrainPixels = 0;
    // Mask image: green = streamed localMesh on screen, red = anchor mesh, blue = neither/unstable.
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = w; maskCanvas.height = h;
    const ctx = maskCanvas.getContext('2d');
    const mask = ctx.createImageData(w, h);
    const paint = (i, r, g, b) => {
      const px = (i / 4) % w, py = h - 1 - Math.floor(i / 4 / w);
      const o = (py * w + px) * 4;
      const lum = (both[i] + both[i + 1] + both[i + 2]) / 6;
      mask.data[o] = r ?? lum; mask.data[o + 1] = g ?? lum; mask.data[o + 2] = b ?? lum; mask.data[o + 3] = 255;
    };
    for (let i = 0; i < both.length; i += 4) {
      const matchLocal = close(both, localOnly, i);
      const matchAnchor = close(both, anchorOnly, i);
      // Pixels where removing either surface changes nothing are not Lukla terrain.
      if (matchLocal && matchAnchor && close(localOnly, anchorOnly, i)) {
        if (!close(both, both2, i)) counts.unstable++;
        paint(i);
        continue;
      }
      terrainPixels++;
      if (!close(both, both2, i)) { counts.unstable++; paint(i, 0, 0, 255); }
      else if (matchLocal && !matchAnchor) { counts.localWins++; paint(i, 40, 200, 60); }
      else if (matchAnchor && !matchLocal) { counts.anchorWins++; paint(i, 230, 40, 40); }
      else if (matchLocal && matchAnchor) { counts.identical++; paint(i); }
      else { counts.neither++; paint(i, 0, 0, 255); }
    }
    ctx.putImageData(mask, 0, 0);
    const maskImage = maskCanvas.toDataURL('image/png');

    // Where the anchor wins, measure how far each surface is along the view ray.
    const THREE = await import('/node_modules/.vite/deps/three.js');
    const raycaster = new THREE.Raycaster();
    const anchorWinPixels = [];
    for (let i = 0; i < both.length; i += 4) {
      if (close(both, both2, i) && close(both, anchorOnly, i) && !close(both, localOnly, i)) anchorWinPixels.push(i / 4);
    }
    const stride = Math.max(1, Math.floor(anchorWinPixels.length / 300));
    const gaps = [];
    let localMissing = 0;
    for (let k = 0; k < anchorWinPixels.length; k += stride) {
      const p = anchorWinPixels[k];
      const x = p % w, y = Math.floor(p / w);
      raycaster.setFromCamera(new THREE.Vector2((x + 0.5) / w * 2 - 1, (y + 0.5) / h * 2 - 1), s.camera);
      const anchorHit = raycaster.intersectObject(surface().mesh, false)[0];
      const localHit = raycaster.intersectObjects(locals, false)[0];
      if (!anchorHit) continue;
      if (!localHit) { localMissing++; continue; }
      gaps.push(localHit.distance - anchorHit.distance);
    }
    gaps.sort((a, b) => a - b);
    const anchorWinRays = {
      sampled: gaps.length + localMissing,
      localMeshMissing: localMissing,
      localBehindAnchorM: gaps.length ? {
        median: +gaps[Math.floor(gaps.length / 2)].toFixed(2),
        p10: +gaps[Math.floor(gaps.length * 0.1)].toFixed(2),
        p90: +gaps[Math.floor(gaps.length * 0.9)].toFixed(2),
      } : null,
    };
    // No classified terrain pixels means the check measured nothing; report null, not 0%.
    const share = n => (terrainPixels ? +(n / terrainPixels).toFixed(4) : null);
    return {
      streamedMeshes: locals.length, visibleStreamedMeshes: shown.length,
      anchorMaterial: anchor.type, terrainPixels,
      measurementFailed: terrainPixels ? null : 'no terrain pixels classified',
      share: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, share(v)])),
      counts,
      anchorWinRays,
      maskImage,
    };
  }

  // Quality change (#1320): the setter's own time, then the main-thread time of each
  // following animate() call, which includes any shader linking on the first draw.
  // Builds with a quality-change shader hold also report how long it held the draw.
  async function switchQuality(quality, frames = 90) {
    s.lastQualityShaderWarmup = undefined;
    const t0 = performance.now();
    s.setRenderQuality(quality);
    const setMs = performance.now() - t0;
    const frameMs = [];
    for (let i = 0; i < frames; i++) {
      await frame();
      const start = performance.now();
      s.animate();
      frameMs.push(performance.now() - start);
    }
    const round = value => Math.round(value * 10) / 10;
    return {
      quality,
      setMs: round(setMs),
      maxFrameMs: round(Math.max(...frameMs)),
      framesOver50Ms: frameMs.filter(ms => ms > 50).length,
      shaderHold: s.lastQualityShaderWarmup ?? null,
      programs: s.renderer.info.programs?.length ?? null,
    };
  }

  window.__tdb = { pump, settle, streamingSummary, views, setView, measure, snapshot, overlap, screenSurvey, detailEnergy, switchQuality };
  return {
    gpu: gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL),
    timerQuery: Boolean(ext),
  };
}

const delay = ms => new Promise(r => setTimeout(r, ms));

await mkdir(OUT_DIR, { recursive: true });
const report = await withBrowserSession({
  origin: process.env.APP_URL || undefined,
  startVite: !process.env.APP_URL,
  width: WIDTH,
  height: HEIGHT,
  timeoutMs: SETTLE_TIMEOUT_MS + 60000,
}, async ({ send, evaluate, origin, gpuAngle, exceptions, consoleMessages }) => {
  await send('Page.addScriptToEvaluateOnNewDocument', { source: PRELUDE });
  await send('Page.navigate', { url: `${origin}/` });
  for (let i = 0; i < 480 && !(await evaluate('Boolean(window.simulator?.startupReady)').catch(() => false)); i++) await delay(500);
  const env = await evaluate(installPageHelpers);
  console.log(`GPU: ${env.gpu} (angle=${gpuAngle}, timer query=${env.timerQuery})`);
  if (/swiftshader|llvmpipe|software/i.test(env.gpu)) throw new Error(`Software renderer detected: ${env.gpu}`);

  await evaluate(`(async () => {
    const s = window.simulator;
    s.setBrowserActive?.(true);
    s.demoDirector?.stop();
    s.gameFlow.enterFlight();
    s.setAirport('lukla');
  })()`);
  for (let i = 0; i < 480; i++) {
    const ready = await evaluate(`(() => { const s = window.simulator; const r = s.airportStreamer?.regionFor?.('VNLK');
      return Boolean(s.activeAirport === 'lukla' && s.luklaTerrain?.isLoaded && s.luklaTerrain?.imageryLoaded !== false && r?.airport?.isLoaded); })()`);
    if (ready) break;
    await delay(500);
  }
  await evaluate(`(async () => {
    const s = window.simulator;
    s.setPreset('approach');
    s.freezePhysics = true;
    s.cameraSystem.setMode(1);
    s.setTimeOfDay(10.5, { persist: false, userChoice: false });
    window.__rafStub = true;
    await new Promise(r => setTimeout(r, 200));
  })()`);
  if (SILHOUETTE_PATCH_OFF) {
    // A/B against the same build: never build the near-camera silhouette patch (#1321).
    // Patched on the terrain's class: a dev server may serve the config module twice.
    const off = await evaluate(`(() => {
      const ow = window.simulator.luklaTerrain?.openWorld;
      if (!ow?.updateSilhouettePatch) return false;
      Object.getPrototypeOf(ow).updateSilhouettePatch = function () {
        this.silhouettePatch = null;
        this.patchJob = null;
        this.syncSilhouettePatchTiles();
      };
      return true;
    })()`);
    if (!off) throw new Error('SILHOUETTE_PATCH=0: no Lukla open-world terrain to patch');
  }

  const views = await evaluate('window.__tdb.views()');
  const viewNames = Object.keys(views).filter(name => !VIEW_FILTER || VIEW_FILTER.has(name));
  const results = [];
  const overlapResults = [];
  const energyResults = [];
  const switchResults = [];
  for (const quality of QUALITIES) {
    // Switch at one settled view so every quality change compiles the same scene.
    await evaluate(`window.__tdb.setView(${JSON.stringify(views[SWITCH_VIEW])})`);
    await evaluate(`window.__tdb.settle(${SETTLE_TIMEOUT_MS})`);
    const switched = await evaluate(`window.__tdb.switchQuality(${JSON.stringify(quality)})`);
    switchResults.push(switched);
    console.log(`switch → ${quality.padEnd(11)} setter ${switched.setMs} ms | max frame ${switched.maxFrameMs} ms | frames > 50 ms ${switched.framesOver50Ms} | shader hold ${JSON.stringify(switched.shaderHold)} | programs ${switched.programs}`);
    for (const name of viewNames) {
      await evaluate(`window.__tdb.setView(${JSON.stringify(views[name])})`);
      const settle = await evaluate(`window.__tdb.settle(${SETTLE_TIMEOUT_MS})`);
      const streaming = await evaluate('window.__tdb.streamingSummary()');
      const metrics = await evaluate(`window.__tdb.measure(${SAMPLES})`);
      const image = await evaluate('window.__tdb.snapshot()');
      const file = `${name}-${quality}.jpg`;
      await writeFile(resolve(OUT_DIR, file), Buffer.from(image.split(',')[1], 'base64'));
      const pixelRatio = await evaluate('window.simulator.renderer.getPixelRatio()');
      const screen = await evaluate('window.__tdb.screenSurvey()');
      const row = { view: name, quality, pixelRatio, settle, streaming, screen, ...metrics, file };
      results.push(row);
      console.log(`${quality.padEnd(11)} ${name.padEnd(17)} gpu median ${metrics.gpuMs?.median ?? '-'} ms p95 ${metrics.gpuMs?.p95 ?? '-'} | cpu median ${metrics.cpuFrameMs?.median} ms | calls ${metrics.drawCalls} | settled ${settle.settled} (${settle.ms} ms) | screen ${JSON.stringify(screen.surfaces)} ${JSON.stringify(screen.streamedImageryLevels)} | threshold tile z${streaming?.thresholdTile?.level} | tris ${metrics.triangles} | patch ${JSON.stringify(streaming?.silhouettePatch)}`);
      if (quality === 'balanced' && OVERLAP_VIEWS.has(name)) {
        const { maskImage, ...overlap } = await evaluate('window.__tdb.overlap()');
        const maskFile = `overlap-${name}-${quality}.png`;
        await writeFile(resolve(OUT_DIR, maskFile), Buffer.from(maskImage.split(',')[1], 'base64'));
        overlapResults.push({ view: name, quality, ...overlap, maskFile });
        console.log(`overlap ${name}: ${overlap.measurementFailed ? `FAILED (${overlap.measurementFailed})` : JSON.stringify(overlap.share)} (streamed meshes ${overlap.visibleStreamedMeshes}/${overlap.streamedMeshes}) anchor-win rays ${JSON.stringify(overlap.anchorWinRays)}`);
      }
    }
    if (ENERGY && quality !== 'ultraLow') {
      const energy = await evaluate(`window.__tdb.detailEnergy(${JSON.stringify(ENERGY_DISTANCES_M)})`);
      if (energy) {
        for (const row of energy.rows) {
          row.file = `energy-${row.distanceM}m-${quality}.jpg`;
          await writeFile(resolve(OUT_DIR, row.file), Buffer.from(row.image.split(',')[1], 'base64'));
          delete row.image;
        }
        energyResults.push({ quality, ...energy });
        if (energy.rows[0].normalEnergy !== undefined) console.log(`energy ${quality}: ${energy.rows.map(r => `${r.distanceM} m normal ${r.normalEnergy} brightness ${r.brightnessEnergy} mean ${(100 * r.meanLumaShift).toFixed(2)} %`).join(' | ')} | far/near normal ${energy.farToNearNormalEnergy}`);
      }
    }
  }
  return {
    capturedAt: new Date().toISOString(),
    gpu: env.gpu,
    gpuAngle,
    timerQuery: env.timerQuery,
    viewport: [WIDTH, HEIGHT],
    samplesPerRow: SAMPLES,
    timeOfDay: 10.5,
    views: Object.fromEntries(viewNames.map(name => [name, views[name]])),
    results,
    overlap: overlapResults,
    detailEnergy: energyResults,
    qualitySwitches: switchResults,
    pageExceptions: exceptions.slice(0, 20),
    // Shader compile and link failures are logged by three, not thrown.
    consoleErrors: consoleMessages.filter(message => message.type === 'error')
      .map(message => message.args.map(arg => arg.value ?? arg.description ?? '').join(' ').slice(0, 2000)).slice(0, 20),
  };
});

await writeFile(resolve(OUT_DIR, 'baseline.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(`Wrote ${resolve(OUT_DIR, 'baseline.json')}`);
