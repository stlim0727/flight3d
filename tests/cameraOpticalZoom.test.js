import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CameraSystem } from '../src/cameras/CameraSystem.js';
import { AIRCRAFT_REGISTRY } from '../src/config/aircraftConfigs.js';

const DEG = Math.PI / 180;

/**
 * Wheel events are registered on the canvas element, so the listeners are
 * captured the same way tests/cameraMouseLook.test.js does.
 */
function withMode(mode) {
  const previousWindow = globalThis.window;
  const domListeners = new Map();
  globalThis.window = { innerWidth: 1200, innerHeight: 800, addEventListener: () => {} };
  try {
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.08, 1000);
    const dom = { style: {}, addEventListener: (name, fn) => domListeners.set(name, fn) };
    const cam = new CameraSystem(camera, dom);
    cam.setMode(mode, true);
    return {
      cam,
      camera,
      wheel: (deltaY) => domListeners.get('wheel')({ deltaY })
    };
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
}

function aircraftAt(x, y, z) {
  const aircraft = new THREE.Object3D();
  aircraft.position.set(x, y, z);
  aircraft.updateMatrixWorld(true);
  return aircraft;
}

describe('CameraSystem optical zoom', () => {
  it('gives each exterior aircraft 6x framing without changing distance, height, or optical limits in other views', () => {
    for (const config of Object.values(AIRCRAFT_REGISTRY)) {
      for (const mode of [CameraSystem.MODES.CHASE, CameraSystem.MODES.DRONE]) {
        const { cam, camera, wheel } = withMode(mode);
        cam.loadAircraftConfig(config);
        const framing = [cam.chaseDistance, cam.chaseHeight, cam.droneDistance, cam.droneHeight];
        for (let i = 0; i < 50; i++) wheel(-100);
        assert.equal(cam.opticalZoom, 6, config.id);
        const fov = cam.applyBaseFov(54);
        assert.ok(Math.abs(Math.tan(27 * DEG) / Math.tan(fov * DEG / 2) - 6) < 1e-9);
        assert.deepEqual([cam.chaseDistance, cam.chaseHeight, cam.droneDistance, cam.droneHeight], framing);
        assert.equal(cam.userLookOverridden, true);
        assert.equal(cam.setMode(CameraSystem.MODES.TOWER), false);
        cam.applyPinchZoom(-10000);
        assert.equal(cam.opticalZoom, 0.5);
        cam.applyPinchZoom(10000);
        assert.equal(cam.opticalZoom, 6);
        cam.resetLook();
        assert.equal(cam.opticalZoom, 1);
        assert.ok(Math.abs(cam.applyBaseFov(54) - 54) < 1e-9);
        assert.equal(camera.fov, cam.applyBaseFov(54));
        wheel(-100);
        cam.setMode(CameraSystem.MODES.COCKPIT, true);
        assert.equal(cam.opticalZoom, 1);
        assert.equal(cam.opticalZoomLimit(), 4);
        cam.setMode(CameraSystem.MODES.TOWER, true);
        assert.equal(cam.opticalZoomLimit(), 8);
      }
    }
  });

  it('magnifies with scroll up and widens with scroll down, clamped at both ends', () => {
    for (const mode of [
      CameraSystem.MODES.COCKPIT,
      CameraSystem.MODES.CHASE,
      CameraSystem.MODES.WING,
      CameraSystem.MODES.TOWER,
      CameraSystem.MODES.FLYBY,
      CameraSystem.MODES.GEAR,
      CameraSystem.MODES.DRONE,
      CameraSystem.MODES.HUD,
      CameraSystem.MODES.BANDIT_POV,
    ]) {
      const { cam, wheel } = withMode(mode);
      assert.equal(cam.usesOpticalZoom(), true, `${cam.getViewName()} supports optical zoom`);
      assert.equal(cam.opticalZoom, 1, 'views open unzoomed');

      wheel(-100);
      assert.ok(cam.opticalZoom > 1, `${cam.getViewName()}: scroll up magnifies`);
      for (let i = 0; i < 60; i++) wheel(-100);
      assert.equal(cam.opticalZoom, cam.opticalZoomLimit(), `${cam.getViewName()}: zoom-in saturates at the view maximum`);

      for (let i = 0; i < 80; i++) wheel(100);
      assert.equal(cam.opticalZoom, cam.opticalZoomFloor(), `${cam.getViewName()}: zoom-out saturates at the view minimum`);
    }
  });

  it('excludes director and CAD modes from optical zoom', () => {
    for (const mode of [CameraSystem.MODES.DIRECTOR, CameraSystem.MODES.CAD]) {
      const { cam, wheel } = withMode(mode);
      assert.equal(cam.usesOpticalZoom(), false, `${cam.getViewName()} manages its own zoom`);
      wheel(-100);
      assert.equal(cam.opticalZoom, 1, `${cam.getViewName()} wheel does not mutate opticalZoom`);
      cam.applyPinchZoom(200);
      assert.equal(cam.opticalZoom, 1, `${cam.getViewName()} pinch does not mutate opticalZoom`);
    }
  });

  it('supports wide-to-tele optical zoom on flyby without moving the vantage point', () => {
    const { cam, camera, wheel } = withMode(CameraSystem.MODES.FLYBY);
    const aircraft = aircraftAt(0, 120, 0);
    cam.update(0.1, aircraft, { onGround: false });
    const before = camera.position.clone();

    assert.equal(cam.opticalZoomFloor(), 0.5, 'flyby can widen to 0.5x');
    assert.equal(cam.opticalZoomLimit(), 8, 'flyby can magnify to 8x');

    for (let i = 0; i < 60; i++) wheel(-100);
    cam.update(0.1, aircraft, { onGround: false });
    assert.equal(cam.opticalZoom, 8);
    assert.ok(before.distanceTo(camera.position) < 1e-6, 'flyby zoom is optical, not a dolly');
    const teleFov = cam.applyBaseFov(54);
    assert.ok(teleFov > 0 && teleFov < 8, `8x narrows flyby base FOV to ${teleFov.toFixed(2)}°`);

    for (let i = 0; i < 80; i++) wheel(100);
    cam.update(0.1, aircraft, { onGround: false });
    assert.equal(cam.opticalZoom, 0.5);
    const wideFov = cam.applyBaseFov(54);
    assert.ok(wideFov > 54, `0.5x widens flyby base FOV to ${wideFov.toFixed(2)}°`);
  });

  it('magnifies the tower to 8x while the cockpit keeps its 4x ceiling', () => {
    const tower = withMode(CameraSystem.MODES.TOWER);
    assert.equal(tower.cam.opticalZoomLimit(), 8, 'the tower view allows eightfold magnification');
    for (let i = 0; i < 60; i++) tower.wheel(-100);
    assert.equal(tower.cam.opticalZoom, 8, 'the scroll wheel reaches the tower maximum');
    const towerFov = tower.cam.applyBaseFov(54);
    assert.ok(towerFov > 0 && towerFov < 8, `8x narrows the 54° tower base to ${towerFov.toFixed(2)}°`);

    tower.cam.opticalZoom = 1;
    tower.cam.applyPinchZoom(400);
    assert.ok(tower.cam.opticalZoom > 3, 'pinch spread climbs toward the same eightfold ceiling');

    const cockpit = withMode(CameraSystem.MODES.COCKPIT);
    assert.equal(cockpit.cam.opticalZoomLimit(), 4, 'the cockpit ceiling is unchanged');
    for (let i = 0; i < 60; i++) cockpit.wheel(-100);
    assert.equal(cockpit.cam.opticalZoom, 4, 'the cockpit still stops at 4x');
  });

  it('pinch spread magnifies and pinch collapse cancels it in both zoomable views', () => {
    for (const mode of [CameraSystem.MODES.COCKPIT, CameraSystem.MODES.TOWER, CameraSystem.MODES.CHASE, CameraSystem.MODES.DRONE]) {
      const { cam } = withMode(mode);
      cam.applyPinchZoom(200);
      assert.ok(cam.opticalZoom > 1.5, `${cam.getViewName()}: fingers spreading apart magnifies`);
      cam.applyPinchZoom(-200);
      assert.ok(Math.abs(cam.opticalZoom - 1) < 1e-6, 'the reverse gesture unwinds the zoom');
    }
  });

  it('keeps the tower eye point fixed while the field of view narrows', () => {
    const { cam, camera, wheel } = withMode(CameraSystem.MODES.TOWER);
    const aircraft = aircraftAt(40, 12, 60);
    cam.update(0.1, aircraft, {});
    const before = camera.position.clone();
    wheel(-100);
    wheel(-100);
    cam.update(0.1, aircraft, {});
    assert.ok(cam.opticalZoom > 1);
    assert.ok(before.distanceTo(camera.position) < 1e-6, 'tower zoom is optical, not a dolly');
    const zoomedFov = cam.applyBaseFov(54);
    assert.ok(zoomedFov < 54, 'a narrower field of view enlarges the aircraft');
    assert.ok(Math.abs(camera.fov - zoomedFov) < 1e-9, 'the frame picks up the zoomed field of view');
  });

  it('routes mouse and touch look to the fixed carrier tower and keeps its eye aboard', () => {
    const { cam, camera } = withMode(CameraSystem.MODES.CHASE);
    cam.autoResetGaze = true; // return path is opt-in now
    const tower = aircraftAt(12, 46, -8);
    const updateTower = () => cam.update(1 / 60, tower, {}, null, true);
    updateTower();
    const centered = camera.quaternion.clone();
    assert.equal(cam.getViewName(), 'CARRIER TOWER');
    assert.equal(cam.isPovModified(), false);

    cam.isDragging = true;
    cam.applyDragDelta(60, 24, false);
    updateTower();
    assert.notEqual(cam.towerLookYaw, 0);
    assert.notEqual(cam.towerLookPitch, 0);
    assert.equal(cam.chaseYaw, 0);
    assert.ok(camera.quaternion.angleTo(centered) > 0.05);
    const mouseView = camera.quaternion.clone();

    cam.applyTouchDragDelta(-40, 0);
    tower.position.x += 15;
    updateTower();
    assert.ok(camera.quaternion.angleTo(mouseView) > 0.05);
    assert.deepEqual(camera.position.toArray(), tower.position.toArray());
    assert.equal(cam.isPovModified(), true);

    cam.isDragging = false;
    const offset = Math.abs(cam.towerLookYaw);
    updateTower();
    assert.ok(Math.abs(cam.towerLookYaw) < offset);
    cam.resetPov();
    updateTower();
    assert.ok(camera.quaternion.angleTo(centered) < 1e-6);

    cam.update(1 / 60, tower, {});
    cam.applyDragDelta(60, 0, false);
    assert.notEqual(cam.chaseYaw, 0);
    assert.equal(cam.towerLookYaw, 0);
  });

  it('leaves the base field of view untouched at 1x and scales the half-angle tangent by the magnification', () => {
    const { cam, camera } = withMode(CameraSystem.MODES.COCKPIT);
    assert.ok(Math.abs(cam.applyBaseFov(60) - 60) < 1e-9, '1x reproduces the cockpit base FOV');
    assert.ok(Math.abs(camera.fov - 60) < 1e-9);

    const wideProjection = camera.projectionMatrix.elements[5];
    cam.zoomOpticalBy(2);
    const zoomedFov = cam.applyBaseFov(60);
    const ratio = Math.tan(30 * DEG) / Math.tan((zoomedFov / 2) * DEG);
    assert.ok(Math.abs(ratio - 2) < 1e-9, `2x must double apparent size, got ${ratio}`);
    assert.ok(camera.projectionMatrix.elements[5] > wideProjection, 'the projection matrix is rebuilt for the new field of view');

    // Portrait bases are already widened to protect horizontal coverage; the
    // zoom composes on whatever base the frame chose.
    cam.zoomOpticalBy(2);
    const portraitFov = cam.applyBaseFov(100);
    assert.ok(Math.abs((Math.tan(50 * DEG) / Math.tan((portraitFov / 2) * DEG)) - 4) < 1e-9);
  });

  it('magnifies exterior views without moving their aircraft-specific eye distance', () => {
    for (const [mode, distanceKey] of [[CameraSystem.MODES.CHASE, 'chaseDistance'], [CameraSystem.MODES.DRONE, 'droneDistance']]) {
      const { cam, wheel } = withMode(mode);
      const before = cam[distanceKey];
      wheel(-100);
      assert.equal(cam[distanceKey], before);
      assert.ok(cam.opticalZoom > 1);
      assert.equal(cam.usesOpticalZoom(), true);
    }
  });

  it('treats a zoom gesture as manual control and drops magnification on view changes', () => {
    const { cam, wheel } = withMode(CameraSystem.MODES.COCKPIT);
    wheel(-100);
    assert.equal(cam.userLookOverridden, true, 'zooming holds the framing against automatic camera cuts');
    assert.equal(cam.setMode(CameraSystem.MODES.CHASE), false, 'automatic mode switch is blocked');
    assert.equal(cam.mode, CameraSystem.MODES.COCKPIT);

    assert.equal(cam.setMode(CameraSystem.MODES.TOWER, true), true);
    assert.equal(cam.opticalZoom, 1, 'choosing another view starts unzoomed');
    assert.equal(cam.userLookOverridden, false);
  });

  it('clears magnification with the centered-view reset', () => {
    const { cam, camera } = withMode(CameraSystem.MODES.COCKPIT);
    cam.applyBaseFov(60);
    cam.zoomOpticalBy(3);
    cam.applyBaseFov(60);
    assert.ok(camera.fov < 60);
    cam.resetLook();
    assert.equal(cam.opticalZoom, 1);
    assert.ok(Math.abs(cam.applyBaseFov(60) - 60) < 1e-9, 'double-click / double-tap restores the unzoomed field of view');
    assert.ok(Math.abs(camera.fov - 60) < 1e-6);
  });

  it('leans the pilot forward and up while magnifying, then returns to the seat', () => {
    const { cam, camera } = withMode(CameraSystem.MODES.COCKPIT);
    const aircraft = aircraftAt(0, 0, 0);
    cam.update(0.1, aircraft, {});
    const eyeAt1x = camera.position.clone();
    const gazeAt1x = camera.getWorldDirection(new THREE.Vector3());
    assert.ok(eyeAt1x.distanceTo(cam.cockpitHeadOffset) < 1e-6, 'the eye starts at the seat reference');

    cam.zoomOpticalBy(cam.opticalZoomMax);
    cam.update(0.1, aircraft, {});
    assert.ok(camera.position.z < eyeAt1x.z - 0.1, 'lean moves toward the windscreen');
    assert.ok(camera.position.y > eyeAt1x.y, 'lean raises the eye above the panel');
    assert.ok(camera.position.distanceTo(eyeAt1x) < 0.25, 'lean stays within the cockpit');

    const gazeZoomed = camera.getWorldDirection(new THREE.Vector3());
    const expectedLift = (cam.opticalZoomMax - 1) * cam.cockpitZoomGazeLift;
    assert.ok(Math.abs(gazeAt1x.angleTo(gazeZoomed) - expectedLift) < 1e-6,
      `the magnified cone rises ${expectedLift.toFixed(2)} rad as the field of view narrows`);
    assert.ok(gazeZoomed.y > gazeAt1x.y, 'the cone swings up toward the windscreen, not down into the panel');

    cam.resetLook();
    cam.update(0.1, aircraft, {});
    assert.ok(camera.position.distanceTo(eyeAt1x) < 1e-6, 'reset restores the seated eye');
    assert.ok(camera.getWorldDirection(new THREE.Vector3()).angleTo(gazeAt1x) < 1e-6,
      'centering the view aims the pilot ahead again');

    // A deliberate aim belongs to the pilot: the zoom must not drag it around.
    cam.lookPitch = -0.25 - 0.8; // past the 0.42 rad centre-aim window
    cam.update(0.1, aircraft, {});
    const aimed = camera.getWorldDirection(new THREE.Vector3());
    cam.zoomOpticalBy(cam.opticalZoomMax);
    cam.update(0.1, aircraft, {});
    assert.ok(aimed.angleTo(camera.getWorldDirection(new THREE.Vector3())) < 1e-6,
      'looking away from the centre suppresses the zoom gaze lift');

    // The lift must fade, not switch: the hard gate snapped the frame by the
    // full gaze lift the moment a drag crossed the look-away edge.
    const elevation = () => Math.asin(camera.getWorldDirection(new THREE.Vector3()).y);
    cam.lookPitch = -0.25;
    cam.lookYaw = 0.375;
    cam.update(0.1, aircraft, {});
    const justInside = elevation();
    cam.lookYaw = 0.385;
    cam.update(0.1, aircraft, {});
    assert.ok(Math.abs(elevation() - justInside) < 0.02,
      'crossing the look-away edge moves the view by a drag, not by the whole lift');

    cam.lookYaw = 0.19; // halfway out of the window
    cam.update(0.1, aircraft, {});
    assert.ok(Math.abs(elevation() - (-0.25 + 0.5 * expectedLift)) < 1e-6,
      'the lift halves halfway to the look-away edge');
    cam.lookYaw = 0;

    const tower = withMode(CameraSystem.MODES.TOWER);
    tower.cam.update(0.1, aircraft, {});
    const seated = tower.camera.position.clone();
    tower.cam.zoomOpticalBy(3);
    tower.cam.update(0.1, aircraft, {});
    assert.ok(tower.camera.position.equals(seated), 'the tower cab never moves');
  });

  it('keeps lean aircraft-relative across hold, reverse zoom and a banked portrait view', () => {
    const { cam, camera } = withMode(CameraSystem.MODES.COCKPIT);
    camera.aspect = 0.6;
    const aircraft = aircraftAt(30, 100, -70);
    aircraft.rotation.set(0.2, 1.1, 0.5);
    aircraft.updateMatrixWorld(true);
    cam.update(0.1, aircraft, {});
    const seated = camera.position.clone();
    cam.applyPinchZoom(150);
    cam.update(0.1, aircraft, {});
    const leaned = camera.position.clone();
    const localDelta = leaned.clone().sub(seated).applyQuaternion(aircraft.quaternion.clone().invert());
    assert.ok(localDelta.z < 0 && localDelta.y > 0);
    assert.ok(Math.abs(localDelta.x) < 1e-6, 'no sideways movement');
    cam.lookYaw = 1;
    for (let i = 0; i < 30; i++) cam.update(1 / 60, aircraft, {});
    assert.ok(camera.position.distanceTo(leaned) < 1e-6, 'holding and turning the head do not drift');
    cam.applyPinchZoom(-150);
    cam.update(0.1, aircraft, {});
    assert.ok(camera.position.distanceTo(seated) < 1e-6, 'reverse pinch returns to the seat');
    cam.photoCockpit = true;
    cam.update(0.1, aircraft, {});
    const photoEye = camera.position.clone();
    cam.zoomOpticalBy(4);
    cam.update(0.1, aircraft, {});
    assert.ok(camera.position.distanceTo(photoEye) < 1e-6, 'photo overlay retains its fixed eye');
  });

  it('ignores non-finite ratios and no-op ratios without touching the view', () => {
    const { cam } = withMode(CameraSystem.MODES.COCKPIT);
    assert.equal(cam.zoomOpticalBy(Number.NaN), false);
    assert.equal(cam.zoomOpticalBy(1), false);
    assert.equal(cam.opticalZoom, 1);
    assert.equal(cam.userLookOverridden, false, 'a rejected gesture does not claim manual control');
  });
});
