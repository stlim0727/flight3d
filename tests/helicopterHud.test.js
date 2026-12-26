import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isHelicopterAircraft,
  computeBodyHorizontalVelocityKt,
  computeVrsCaution,
  computeHelicopterHudLayout,
  computeHelicopterHudState,
} from '../src/ui/helicopterHud.js';

function yawQuat(rad) {
  return { x: 0, y: Math.sin(rad / 2), z: 0, w: Math.cos(rad / 2) };
}

test('isHelicopterAircraft recognizes MD500 and helicopter configs only', () => {
  assert.equal(isHelicopterAircraft('MD500'), true);
  assert.equal(isHelicopterAircraft('CUSTOM', { type: 'helicopter' }), true);
  assert.equal(isHelicopterAircraft('CUSTOM', { category: 'helicopter' }), true);
  assert.equal(isHelicopterAircraft('CUSTOM', { isHelicopter: true }), true);
  assert.equal(isHelicopterAircraft('F16'), false);
  assert.equal(isHelicopterAircraft('Cessna172', { type: 'prop' }), false);
  assert.equal(isHelicopterAircraft('Boeing737', null), false);
});

test('computeBodyHorizontalVelocityKt projects world velocity into heading frame', () => {
  // Identity heading (nose along -Z, right along +X)
  const northVel = computeBodyHorizontalVelocityKt({ x: 0, y: 0, z: -10 }, yawQuat(0));
  assert.ok(Math.abs(northVel.forwardKt - 19.4384) < 0.01);
  assert.ok(Math.abs(northVel.rightKt) < 0.01);

  const eastDrift = computeBodyHorizontalVelocityKt({ x: 5, y: 0, z: 0 }, yawQuat(0));
  assert.ok(Math.abs(eastDrift.forwardKt) < 0.01);
  assert.ok(Math.abs(eastDrift.rightKt - 9.7192) < 0.01);

  // Facing east (yaw = -90 deg in Y-up right-handed frame: nose along +X)
  const facingEast = computeBodyHorizontalVelocityKt({ x: 10, y: 0, z: 0 }, yawQuat(-Math.PI / 2));
  assert.ok(Math.abs(facingEast.forwardKt - 19.4384) < 0.01);
  assert.ok(Math.abs(facingEast.rightKt) < 0.01);
});

test('computeVrsCaution flags low-speed rapid descent above ground buffer only', () => {
  assert.equal(computeVrsCaution({ iasKnots: 10, groundSpeedKnots: 12, vsiFpm: -700, agl: 30, onGround: false }), true);
  assert.equal(computeVrsCaution({ iasKnots: 10, groundSpeedKnots: 12, vsiFpm: -300, agl: 30, onGround: false }), false);
  assert.equal(computeVrsCaution({ iasKnots: 35, groundSpeedKnots: 35, vsiFpm: -900, agl: 50, onGround: false }), false);
  assert.equal(computeVrsCaution({ iasKnots: 5, groundSpeedKnots: 5, vsiFpm: -900, agl: 2, onGround: false }), false);
  assert.equal(computeVrsCaution({ iasKnots: 5, groundSpeedKnots: 5, vsiFpm: -900, agl: 30, onGround: true }), false);
});

test('computeHelicopterHudState computes torque, dual tach, hover fade, and radalt states', () => {
  const hoverState = computeHelicopterHudState({
    torquePct: 72,
    throttle: 0.56,
    hoverCollectiveEst: 0.52,
    rotorRpmPct: 100,
    engine1: { n2: 100 },
    engineOn: true,
    agl: 8,
    radioAltFt: 26,
    groundEffect: 1.15,
    onGround: false,
    iasKnots: 12,
    groundSpeedKnots: 12,
    vsiFpm: -50,
  }, {
    linearVelocity: { x: 2, y: 0, z: -5 },
    quaternion: yawQuat(0),
  });

  assert.equal(hoverState.torque.level, 'normal');
  assert.equal(hoverState.torque.hoverEstPct, 52);
  assert.ok(Math.abs(hoverState.torque.collectivePct - 56) < 1e-6);
  assert.equal(hoverState.rotor.level, 'normal');
  assert.equal(hoverState.rotor.split, false);
  assert.equal(hoverState.hover.visible, true);
  assert.equal(hoverState.hover.alpha, 1);
  assert.ok(hoverState.hover.normX > 0 && hoverState.hover.normY < 0);
  assert.equal(hoverState.radalt.showNumeric, true);
  assert.equal(hoverState.radalt.level, 'warning');
  assert.equal(hoverState.radalt.inGroundEffect, true);
  assert.equal(hoverState.radalt.vrsCaution, false);

  // Split / autorotation + high torque caution + mid-fade hover
  const splitState = computeHelicopterHudState({
    torquePct: 96,
    throttle: 0.88,
    rotorRpmPct: 94,
    engine1: { n2: 75 },
    engineOn: false,
    agl: 40,
    radioAltFt: 131,
    groundEffect: 1.0,
    onGround: false,
    iasKnots: 32.5,
    groundSpeedKnots: 32.5,
    vsiFpm: -1200,
  });

  assert.equal(splitState.torque.level, 'warning');
  assert.equal(splitState.rotor.level, 'caution');
  assert.equal(splitState.rotor.split, true);
  assert.equal(splitState.rotor.engineOn, false);
  assert.equal(splitState.hover.visible, true);
  assert.ok(Math.abs(splitState.hover.alpha - 0.5) < 0.01);
  assert.equal(splitState.radalt.level, 'caution');
  assert.equal(splitState.radalt.inGroundEffect, false);

  // Fast cruise hides hover vector and radalt numeric
  const cruiseState = computeHelicopterHudState({
    torquePct: 86,
    throttle: 0.72,
    rotorRpmPct: 100,
    engine1: { n2: 100 },
    engineOn: true,
    agl: 250,
    radioAltFt: 820,
    onGround: false,
    iasKnots: 95,
    groundSpeedKnots: 95,
    vsiFpm: 0,
  });

  assert.equal(cruiseState.torque.level, 'caution');
  assert.equal(cruiseState.hover.visible, false);
  assert.equal(cruiseState.hover.alpha, 0);
  assert.equal(cruiseState.radalt.showNumeric, false);
  assert.equal(cruiseState.radalt.level, 'normal');
});

test('computeHelicopterHudLayout moves gauges above side tapes in portrait mode', () => {
  const portrait = computeHelicopterHudLayout({
    speedX: 36,
    altX: 354,
    tapeY: 388,
    tapeHalfH: 145,
    tapeHalfW: 24,
    scale: 0.35,
    small: 9.5,
    font: 10.5,
    hug: true,
    height: 844,
  });
  const tapeTop = 388 - 145;
  assert.ok(portrait.barBottom < tapeTop);
  assert.ok(portrait.barTop >= 844 * 0.175);
  assert.ok(portrait.radY < tapeTop);
  assert.equal(portrait.radStackDir, -1);

  const landscape = computeHelicopterHudLayout({
    speedX: 339,
    altX: 941,
    tapeY: 331,
    tapeHalfH: 145,
    tapeHalfW: 34,
    scale: 1,
    small: 11,
    font: 14,
    hug: false,
    height: 720,
  });
  assert.ok(landscape.trqCenterX < 339 - 34);
  assert.ok(landscape.tachCenterX < landscape.trqCenterX);
  assert.ok(landscape.radY > 331 + 145);
  assert.equal(landscape.radStackDir, 1);
});
