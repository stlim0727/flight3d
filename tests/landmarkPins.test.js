import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { PerspectiveCamera } from 'three';
import { LandmarkPins } from '../src/ui/LandmarkPins.js';
import { landmarkPinIcon } from '../src/ui/landmarkPinIcons.js';
import {
  COCKPIT_CUBE_FACES,
  CockpitOcclusionMask,
  isOpaqueOccluderMaterial,
  isTerrainOccluded,
  sampleCockpitCubemapMask,
} from '../src/ui/landmarkOcclusion.js';
import { CockpitPhotoOverlay } from '../src/aircraft/CockpitPhotoOverlay.js';
import { CameraSystem } from '../src/cameras/CameraSystem.js';
import { inLanguage } from '../src/i18n/index.js';

function fakeContainer() {
  const children = [];
  return {
    hidden: true,
    clientWidth: 1200,
    clientHeight: 800,
    children,
    append(element) { children.push(element); },
  };
}

const childOf = (element, className) => element.children.find(child => child.className === className);
const labelOf = pin => childOf(pin, 'landmark-pin__label');
const iconOf = pin => childOf(childOf(pin, 'landmark-pin__marker'), 'landmark-pin__icon');

test('pin renderer shows localized pin markers with category icons', () => {
  globalThis.document = {
    createElement: () => ({
      className: '', hidden: true, style: {}, textContent: '', innerHTML: '', children: [],
      append(...nodes) { this.children.push(...nodes); },
    }),
  };
  try {
    const origin = { latitude: 37.448, longitude: 126.455 };
    const places = [
      { id: 'station', names: { ko: '첫 번째 장소', en: 'First Place' },
        latitude: origin.latitude + 0.009, longitude: origin.longitude - 0.0039,
        kinds: ['station'], importance: 5 },
      { id: 'peak', names: { ko: '두 번째 장소', en: 'Second Place' },
        latitude: origin.latitude + 0.009, longitude: origin.longitude + 0.0039,
        kinds: ['peak'], importance: 5 },
    ];
    const camera = new PerspectiveCamera(75, 1200 / 800, 1, 100000);
    camera.position.set(0, 100, 0);
    camera.lookAt(0, 100, -1000);
    const sim = {
      camera, activeAirport: 'incheon',
      currentTerrain: { getHeight: () => 0 }, currentAirport: {},
    };

    const container = fakeContainer();
    const pins = new LandmarkPins(container, places);
    inLanguage('en', () => pins.update(sim, true));
    assert.equal(container.hidden, false);
    const visible = container.children.filter(child => !child.hidden);
    assert.deepEqual(visible.map(labelOf).map(label => label.textContent).sort(),
      ['First Place · 1.1 km', 'Second Place · 1.1 km']);
    assert.ok(visible.every(child => child.style.transform?.startsWith('translate3d(')));
    assert.ok(visible.every(child => childOf(child, 'landmark-pin__marker')));
    const icons = visible.map(iconOf).map(icon => icon.innerHTML);
    assert.ok(icons.every(svg => svg.startsWith('<svg')));
    assert.equal(new Set(icons).size, 2, 'station and peak use different icons');

    inLanguage('ko', () => pins.update(sim, true));
    assert.ok(container.children.some(child => !child.hidden
      && labelOf(child).textContent.includes('첫 번째 장소')));

    const filteredContainer = fakeContainer();
    const filtered = new LandmarkPins(filteredContainer, places, ['attraction']);
    inLanguage('en', () => filtered.update(sim, true));
    assert.ok(filteredContainer.children.every(child => child.hidden));
  } finally {
    delete globalThis.document;
  }
});

test('pin renderer merges streamed landmarks, prioritizes major landmarks over overlap, and skips redundant icon writes', () => {
  globalThis.document = {
    createElement: () => {
      let html = '';
      let iconWrites = 0;
      return {
        className: '', hidden: true, style: {}, textContent: '', children: [],
        get innerHTML() { return html; },
        set innerHTML(value) { iconWrites++; html = value; },
        get iconWrites() { return iconWrites; },
        append(...nodes) { this.children.push(...nodes); },
      };
    },
  };
  try {
    const camera = new PerspectiveCamera(75, 1200 / 800, 1, 100000);
    camera.position.set(0, 100, 0);
    camera.lookAt(0, 100, -1000);

    const streamLayer = {
      version: 1,
      records: [
        // Overlapping screen projection along ray x/(-z)=+0.24 (clear of Incheon Airport to the left):
        // major bridge at ~5.1km must defeat minor subway at ~617m
        { id: 'minor-sub', names: { ko: '동네역', en: 'Local Station' }, x: 144, z: -600,
          groundRelative: true, heightOffsetM: 88, kinds: ['station'], importance: 1, prominence: 0.4, streamed: true },
        { id: 'gwangan-bridge', names: { ko: '광안대교', en: 'Gwangan Bridge' }, x: 1200, z: -5000,
          groundRelative: true, heightOffsetM: 45, kinds: ['bridge'], importance: 5, prominence: 0.85, streamed: true },
        // Duplicate of Incheon Airport curated record should be collapsed by dedupeLandmarks
        { id: 'stream-icn-dup', names: { ko: '인천공항', en: 'Incheon International Airport' },
          x: -380, z: -2300, groundRelative: true, heightOffsetM: 28, kinds: ['airport'], importance: 5, streamed: true },
      ],
    };

    const sim = {
      camera,
      activeAirport: 'incheon',
      currentTerrain: { getHeight: () => 0 },
      currentAirport: {},
      geographicLandmarkLayer: streamLayer,
    };

    const container = fakeContainer();
    const pins = new LandmarkPins(container);
    inLanguage('ko', () => pins.update(sim, true));
    const visibleLabels = container.children.filter(c => !c.hidden).map(c => labelOf(c).textContent);
    assert.ok(visibleLabels.some(text => text.startsWith('광안대교')), 'major bridge must win overlap slot');
    assert.ok(!visibleLabels.some(text => text.startsWith('동네역')), 'minor overlapping station must be suppressed');
    assert.equal(visibleLabels.filter(text => text.includes('인천')).length, 1, 'duplicate airport collapsed');

    const bridgePin = container.children.find(c => !c.hidden && labelOf(c).textContent.startsWith('광안대교'));
    const writesAfterFirstFrame = iconOf(bridgePin).iconWrites;
    assert.equal(writesAfterFirstFrame, 1);

    // Second frame with same icon should not rewrite innerHTML
    inLanguage('ko', () => pins.update(sim, true));
    assert.equal(iconOf(bridgePin).iconWrites, writesAfterFirstFrame);

    // New icon kinds produce distinct SVGs
    const kindIcons = ['city', 'bridge', 'park', 'water'].map(kind => landmarkPinIcon({ kinds: [kind] }));
    assert.equal(new Set(kindIcons).size, 4);
    assert.notEqual(kindIcons[0], landmarkPinIcon({ kinds: ['unknown'] }));

    // Switching to a distant customOrigin must drop built-in Incheon catalog pins
    sim.world = { customOrigin: { latitude: 40.6413, longitude: -73.7781 } };
    sim.geographicLandmarkLayer = { version: 2, records: [] };
    inLanguage('en', () => pins.update(sim, true));
    assert.ok(container.children.every(c => c.hidden), 'Incheon catalog pin must not appear at JFK custom origin');
  } finally {
    delete globalThis.document;
  }
});

test('terrain occlusion hides landmarks behind intervening ridges and reveals them when line of sight clears', () => {
  globalThis.document = {
    createElement: () => ({
      className: '', hidden: true, style: {}, textContent: '', innerHTML: '', children: [],
      append(...nodes) { this.children.push(...nodes); },
    }),
  };
  try {
    // Mountain ridge crest at z = -1500 (|x| < 600) peaks at 420m and slopes down to 0m over ±250m.
    const ridgeTerrain = {
      getHeight(x, z) {
        const dz = Math.abs(z + 1500);
        if (dz < 250 && Math.abs(x) < 600) return 420 * (1 - dz / 250);
        return 0;
      },
    };
    const camera = new PerspectiveCamera(75, 1200 / 800, 1, 100000);
    camera.position.set(0, 150, 0);
    camera.lookAt(0, 150, -3000);

    const streamLayer = {
      version: 1,
      records: [
        // Directly behind the 420m ridge at z = -3000 (height 12m -> ray at z=-1500 is ~81m < 420m)
        { id: 'hidden-town', names: { en: 'Hidden Valley Town', ko: '숨겨진 마을' },
          x: 0, z: -3000, groundRelative: true, heightOffsetM: 0, kinds: ['city'], importance: 5, streamed: true },
        // On top of the ridge itself at z = -1500 (clear line of sight to summit)
        { id: 'ridge-peak', names: { en: 'Ridge Peak', ko: '능선 정상' },
          x: 200, z: -1500, groundRelative: true, heightOffsetM: 0, kinds: ['peak'], importance: 4, streamed: true },
        // Clear valley landmark off to the right of the ridge (halfway x = 750 > 600)
        { id: 'clear-bay', names: { en: 'Open Bay', ko: '탁 트인 만' },
          x: 1500, z: -3000, groundRelative: true, heightOffsetM: 0, kinds: ['water'], importance: 3, streamed: true },
      ],
    };

    const sim = {
      camera,
      activeAirport: 'incheon',
      world: { customOrigin: { latitude: 35.5, longitude: 134.8 } },
      currentTerrain: ridgeTerrain,
      currentAirport: {},
      geographicLandmarkLayer: streamLayer,
    };

    const container = fakeContainer();
    const pins = new LandmarkPins(container);
    inLanguage('en', () => pins.update(sim, true));
    let visible = container.children.filter(c => !c.hidden).map(c => labelOf(c).textContent);
    assert.ok(!visible.some(t => t.startsWith('Hidden Valley Town')), 'landmark behind mountain ridge must be hidden');
    assert.ok(visible.some(t => t.startsWith('Ridge Peak')), 'peak on ridge crest remains visible');
    assert.ok(visible.some(t => t.startsWith('Open Bay')), 'unoccluded landmark remains visible');

    // Climb high enough to see over the 420m ridge into the valley beyond
    camera.position.set(0, 950, 0);
    camera.lookAt(0, 150, -3000);
    inLanguage('en', () => pins.update(sim, true));
    visible = container.children.filter(c => !c.hidden).map(c => labelOf(c).textContent);
    assert.ok(visible.some(t => t.startsWith('Hidden Valley Town')), 'valley landmark appears once aircraft climbs over ridge');

    // Unloaded terrain returning null/NaN must not falsely occlude
    assert.equal(isTerrainOccluded(
      new THREE.Vector3(0, 100, 0),
      new THREE.Vector3(0, 100, -2000),
      { getHeight: () => null },
    ), false);
  } finally {
    delete globalThis.document;
  }
});

test('3D cockpit occlusion hides landmarks behind opaque panels while ignoring glass, shadow proxies, and HUD mode', () => {
  globalThis.document = {
    createElement: () => ({
      className: '', hidden: true, style: {}, textContent: '', innerHTML: '', children: [],
      append(...nodes) { this.children.push(...nodes); },
    }),
  };
  try {
    const camera = new PerspectiveCamera(75, 1200 / 800, 0.1, 100000);
    camera.position.set(0, 100, 0);
    camera.lookAt(0, 100, -1000);

    // Build a minimal 3D cockpit in front of the camera:
    // - opaque lower glareshield covering y < 100 (blocks lower landmark)
    // - transparent windshield covering y >= 100 (must NOT block upper landmark)
    // - invisible shadow proxy covering everything (must NOT block anything)
    const aircraftGroup = new THREE.Group();
    const glareshield = new THREE.Mesh(
      new THREE.PlaneGeometry(4, 2),
      new THREE.MeshStandardMaterial({ color: 0x22262e, side: THREE.DoubleSide }),
    );
    glareshield.position.set(0, 98.8, -1.2); // covers y in [97.8, 99.8] at z = -1.2
    const windshield = new THREE.Mesh(
      new THREE.PlaneGeometry(4, 3),
      new THREE.MeshBasicMaterial({ color: 0x88b0cc, transparent: true, opacity: 0.06, depthWrite: false, side: THREE.DoubleSide }),
    );
    windshield.position.set(0, 101.2, -1.2);
    const shadowProxy = new THREE.Mesh(
      new THREE.PlaneGeometry(6, 6),
      new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }),
    );
    shadowProxy.position.set(0, 100, -1.0);
    aircraftGroup.add(glareshield, windshield, shadowProxy);
    aircraftGroup.updateMatrixWorld(true);

    assert.equal(isOpaqueOccluderMaterial(glareshield.material), true);
    assert.equal(isOpaqueOccluderMaterial(windshield.material), false);
    assert.equal(isOpaqueOccluderMaterial(shadowProxy.material), false);

    const streamLayer = {
      version: 1,
      records: [
        // Below eye line (y = -200 at z = -1000 -> intersects z = -1.2 at y = 99.64, inside glareshield)
        { id: 'below-dash', names: { en: 'Below Glareshield', ko: '계기판 아래' },
          x: 0, z: -1000, height: -200, kinds: ['city'], importance: 5, streamed: true },
        // Above eye line (y = 300 at z = -1000 -> intersects z = -1.2 at y = 100.24, through windshield)
        { id: 'through-glass', names: { en: 'Through Windshield', ko: '전방 유리 너머' },
          x: 0, z: -1000, height: 300, kinds: ['peak'], importance: 5, streamed: true },
      ],
    };

    const sim = {
      camera,
      cameraSystem: { mode: CameraSystem.MODES.COCKPIT },
      aircraft: { group: aircraftGroup, isCockpit: true },
      activeAirport: 'incheon',
      world: { customOrigin: { latitude: 35.5, longitude: 134.8 } },
      currentTerrain: { getHeight: () => -500 },
      currentAirport: {},
      geographicLandmarkLayer: streamLayer,
    };

    const container = fakeContainer();
    const pins = new LandmarkPins(container);
    inLanguage('en', () => pins.update(sim, true));
    let visible = container.children.filter(c => !c.hidden).map(c => labelOf(c).textContent);
    assert.ok(!visible.some(t => t.startsWith('Below Glareshield')), 'landmark behind opaque cockpit panel must be hidden');
    assert.ok(visible.some(t => t.startsWith('Through Windshield')), 'landmark visible through transparent glass must remain visible');

    // In HUD camera mode the airframe is hidden, so both landmarks should appear
    sim.cameraSystem.mode = CameraSystem.MODES.HUD;
    inLanguage('en', () => pins.update(sim, true));
    visible = container.children.filter(c => !c.hidden).map(c => labelOf(c).textContent);
    assert.ok(visible.some(t => t.startsWith('Below Glareshield')), 'HUD mode does not apply cockpit occlusion');
    assert.ok(visible.some(t => t.startsWith('Through Windshield')));
  } finally {
    delete globalThis.document;
  }
});

test('cubemap occlusion mask sampling matches Three.js PerspectiveCamera projection across all 6 faces', () => {
  const size = 64;
  const cam = new PerspectiveCamera(90, 1, 0.05, 40);
  const dirs = [
    new THREE.Vector3(1, 0.21, -0.31),
    new THREE.Vector3(-1, -0.41, 0.27),
    new THREE.Vector3(0.31, 1, 0.41),
    new THREE.Vector3(-0.21, -1, -0.51),
    new THREE.Vector3(0.41, -0.31, 1),
    new THREE.Vector3(-0.35, 0.45, -1),
  ];
  for (const dir of dirs) {
    const faces = Array.from({ length: 6 }, () => new Uint8Array(size * size));
    for (let f = 0; f < 6; f++) {
      const { right, up, forward } = COCKPIT_CUBE_FACES[f];
      const basis = new THREE.Matrix4().makeBasis(
        new THREE.Vector3(...right),
        new THREE.Vector3(...up),
        new THREE.Vector3(-forward[0], -forward[1], -forward[2]),
      );
      cam.quaternion.setFromRotationMatrix(basis);
      cam.updateMatrixWorld(true);
      cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
      const local = dir.clone().applyMatrix4(cam.matrixWorldInverse);
      if (local.z < -0.05) {
        const p = dir.clone().project(cam);
        if (Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1) {
          const px = Math.min(size - 1, Math.max(0, Math.floor((p.x * 0.5 + 0.5) * size)));
          const py = Math.min(size - 1, Math.max(0, Math.floor((p.y * 0.5 + 0.5) * size)));
          faces[f][py * size + px] = 255;
        }
      }
    }
    assert.equal(sampleCockpitCubemapMask({ size, faces }, dir), true, `matches ${dir.toArray()}`);
    assert.equal(sampleCockpitCubemapMask({ size, faces }, dir.clone().negate()), false);
  }
});

test('2D photo cockpit overlay occludes opaque panel and live display cutouts but allows transparent windshield', () => {
  const overlay = new CockpitPhotoOverlay();
  overlay.onResize(1376, 768);
  overlay.enabled = true;

  // Synthetic 16x8 mask: top half transparent (windshield), bottom half opaque (glareshield/MIP)
  const w = 16;
  const h = 8;
  const alpha = new Uint8Array(w * h);
  for (let y = 4; y < h; y++) {
    for (let x = 0; x < w; x++) alpha[y * w + x] = 255;
  }
  overlay._alphaMask = { width: w, height: h, alpha };

  // Upper windshield (ndcY = +0.5 -> v = 0.25 -> transparent)
  assert.equal(overlay.isScreenPointOccluded(0, 0.5), false, 'transparent windshield is not occluded');
  // Lower opaque panel (ndcY = -0.5 -> v = 0.75 -> opaque)
  assert.equal(overlay.isScreenPointOccluded(0, -0.5), true, 'opaque panel occludes landmarks');

  // Even if mask were transparent at the PFD display bezel cutout (px=670, py=530 in 1376x768),
  // the live instrument screen rectangle itself must still occlude exterior landmarks.
  overlay._alphaMask = { width: w, height: h, alpha: new Uint8Array(w * h) };
  const pfdNdcX = ((670 / 1376) * 2 - 1);
  const pfdNdcY = 1 - (530 / 768) * 2;
  assert.equal(overlay.isScreenPointOccluded(pfdNdcX, pfdNdcY), true, 'live PFD display rect occludes landmarks');

  overlay.enabled = false;
  assert.equal(overlay.isScreenPointOccluded(pfdNdcX, pfdNdcY), false, 'disabled photo overlay never occludes');
});

test('CockpitOcclusionMask ignores small head sway, rebakes after >=15 cm shift, and reuses face buffers', () => {
  const prevPerf = globalThis.performance;
  let nowMs = 1000;
  globalThis.performance = { now: () => nowMs };
  try {
    let bakeReads = 0;
    const aircraftGroup = new THREE.Group();
    const panel = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.MeshBasicMaterial({ color: 0x333333 }),
    );
    aircraftGroup.add(panel);
    aircraftGroup.updateMatrixWorld(true);

    const camera = new PerspectiveCamera(75, 1, 0.1, 1000);
    camera.position.set(0, 1.5, 0);
    const renderer = {
      autoClear: true,
      shadowMap: { autoUpdate: false, needsUpdate: false },
      getRenderTarget: () => null,
      setRenderTarget() {},
      getClearAlpha: () => 1,
      getClearColor(out) { return out; },
      setClearColor() {},
      clear() {},
      render() {},
      readRenderTargetPixels(_t, _x, _y, _w, _h, buf) {
        bakeReads++;
        buf.fill(0);
      },
    };
    const sim = {
      renderer,
      scene: new THREE.Scene(),
      camera,
      aircraft: { group: aircraftGroup, isCockpit: true },
    };
    const mask = new CockpitOcclusionMask(8);
    const target = new THREE.Vector3(0, 1.5, -100);

    // Initial bake reads 6 cubemap faces.
    mask.isTargetOccluded(sim, target);
    assert.equal(bakeReads, 6);
    const firstFacesRef = mask._mask.faces;

    // Large 25 cm seat/POV shift within 500 ms cooldown must defer rebake.
    nowMs += 200;
    camera.position.set(0.25, 1.5, 0);
    mask.isTargetOccluded(sim, target);
    assert.equal(bakeReads, 6, 'rebake must wait for cooldown');

    // Return near origin and apply small 5 cm G-force head sway after cooldown: must NOT rebake.
    nowMs += 600;
    camera.position.set(0.05, 1.52, 0);
    mask.isTargetOccluded(sim, target);
    assert.equal(bakeReads, 6, 'small eye sway must reuse cached cubemap mask');

    // Meaningful 25 cm eye shift after cooldown elapses triggers a rebake reusing face buffers.
    nowMs += 600;
    camera.position.set(0.25, 1.5, 0);
    mask.isTargetOccluded(sim, target);
    assert.equal(bakeReads, 12, 'meaningful eye shift after cooldown triggers rebake');
    assert.equal(mask._mask.faces[0], firstFacesRef[0], 'face Uint8Array buffers are reused');

    mask.dispose();
  } finally {
    globalThis.performance = prevPerf;
  }
});

test('LandmarkPins caches terrain occlusion within the 150 ms candidate window', () => {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      className: '', hidden: true, style: {}, textContent: '', innerHTML: '', children: [],
      append(...nodes) { this.children.push(...nodes); },
    }),
  };
  try {
    let heightCalls = 0;
    const origin = { latitude: 37.448, longitude: 126.455 };
    const places = [
      { id: 'peak', names: { ko: '산', en: 'Peak' },
        latitude: origin.latitude + 0.02, longitude: origin.longitude,
        kinds: ['peak'], importance: 5 },
    ];
    const camera = new PerspectiveCamera(75, 1200 / 800, 1, 100000);
    camera.position.set(0, 200, 0);
    camera.lookAt(0, 200, -2000);
    const sim = {
      camera, activeAirport: 'incheon',
      currentTerrain: { getHeight: () => { heightCalls++; return 0; } },
      currentAirport: {},
    };
    const pins = new LandmarkPins(fakeContainer(), places);
    inLanguage('en', () => {
      pins.update(sim, true);
      const afterFirst = heightCalls;
      assert.ok(afterFirst > 5, 'initial frame should evaluate terrain occlusion');
      pins.update(sim, true);
      pins.update(sim, true);
      assert.equal(heightCalls, afterFirst, 'subsequent frames inside 150 ms should reuse cached terrain occlusion');
    });
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});
