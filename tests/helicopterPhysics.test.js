import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  HelicopterPhysics,
  MD500_SPECS,
  groundEffectFactor,
  solveInducedVelocity,
} from '../src/physics/HelicopterPhysics.js';

describe('HelicopterPhysics (MD 500)', () => {
  it('sits stably on its skids at idle collective with engine running', () => {
    const heli = new HelicopterPhysics();
    heli.reset({ x: 0, y: -MD500_SPECS.skidBottomY, z: 0, engineOn: true });
    for (let i = 0; i < 200; i++) {
      heli.step(0.02, { collective: 0.05, elevator: 0, aileron: 0, rudder: 0 });
    }
    const t = heli.getTelemetry();
    assert.equal(t.onGround, true);
    assert.ok(t.agl < 0.15, `expected skid contact, got agl=${t.agl}`);
    assert.ok(t.rotorRpmPct > 95 && t.rotorRpmPct < 105, `expected ~100% Nr, got ${t.rotorRpmPct}`);
  });

  it('produces stronger thrust in ground effect than out of ground effect', () => {
    const ige = groundEffectFactor(1.5, MD500_SPECS.rotorRadiusM);
    const oge = groundEffectFactor(30, MD500_SPECS.rotorRadiusM);
    assert.ok(ige > 1.1, `expected noticeable IGE boost, got ${ige}`);
    assert.ok(Math.abs(oge - 1.0) < 0.01, `expected OGE near 1.0, got ${oge}`);
  });

  it('reduces induced velocity in forward flight (effective translational lift)', () => {
    const w = MD500_SPECS.massKg * 9.80665;
    const area = Math.PI * MD500_SPECS.rotorRadiusM ** 2;
    const viHover = solveInducedVelocity(w, 1.225, area, 0, 0);
    const viForward = solveInducedVelocity(w, 1.225, area, 25, 0);
    assert.ok(viForward < viHover * 0.55, `expected ETL drop: hover=${viHover}, fwd=${viForward}`);
  });

  it('lifts off cleanly when collective exceeds hover estimate', () => {
    const heli = new HelicopterPhysics();
    heli.reset({ x: 0, y: -MD500_SPECS.skidBottomY, z: 0, engineOn: true });
    const hvr = heli.hoverCollectiveEstimate(0, 1.5);
    assert.ok(hvr > 0.2 && hvr < 0.85, `hover collective estimate out of range: ${hvr}`);

    for (let i = 0; i < 150; i++) {
      heli.step(0.02, { collective: Math.min(1, hvr + 0.16), elevator: 0, aileron: 0, rudder: -0.25 });
    }
    const t = heli.getTelemetry();
    assert.ok(t.agl > 1.5, `expected climb off skids, got agl=${t.agl}`);
    assert.ok(t.vsi > 0.2, `expected positive VSI, got ${t.vsi}`);
  });

  it('couples collective torque into yaw requiring anti-torque pedal', () => {
    const heli = new HelicopterPhysics();
    heli.reset({ x: 0, y: 40, z: 0, engineOn: true });
    heli.yawAssist = false;
    for (let i = 0; i < 40; i++) {
      heli.step(0.02, { collective: 0.72, elevator: 0, aileron: 0, rudder: 0 });
    }
    const noPedalYawRate = heli.angularVelocity[1];
    assert.ok(noPedalYawRate < -0.05, `expected right yaw (-Y) from CCW main rotor torque, got ${noPedalYawRate}`);

    const heliLeftPedal = new HelicopterPhysics();
    heliLeftPedal.reset({ x: 0, y: 40, z: 0, engineOn: true });
    heliLeftPedal.yawAssist = false;
    for (let i = 0; i < 40; i++) {
      heliLeftPedal.step(0.02, { collective: 0.72, elevator: 0, aileron: 0, rudder: -0.8 });
    }
    assert.ok(heliLeftPedal.angularVelocity[1] > noPedalYawRate, 'left pedal must counteract main rotor torque');
  });

  it('captures and clears force trim offsets', () => {
    const heli = new HelicopterPhysics();
    heli.captureForceTrim(-0.4, 0.2);
    assert.ok(heli.trimPitch < 0);
    assert.ok(heli.trimRoll > 0);
    heli.clearForceTrim();
    assert.equal(heli.trimPitch, 0);
    assert.equal(heli.trimRoll, 0);
  });

  it('keeps rotor spinning during engine-off autorotation descent', () => {
    const heli = new HelicopterPhysics();
    heli.reset({ x: 0, y: 120, z: 0, engineOn: false });
    heli.rotorOmega = heli.omegaNominal;
    heli.velocity = [0, -8, -18];
    for (let i = 0; i < 80; i++) {
      heli.step(0.02, { collective: 0.08, elevator: 0, aileron: 0, rudder: 0 });
    }
    const t = heli.getTelemetry();
    assert.equal(t.torquePct, 0);
    assert.ok(t.rotorRpmPct > 65, `expected autorotation to sustain rotor RPM, got ${t.rotorRpmPct}`);
  });
});
