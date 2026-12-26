const MPS_TO_KT = 1.94384;
const M_TO_FT = 3.28084;

const HOVER_FULL_ALPHA_KT = 25;
const HOVER_FADE_OUT_KT = 40;
const HOVER_FULL_SCALE_KT = 20;
const RADALT_MAX_FT = 500;
const TACH_SCALE_MAX_PCT = 110;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function finiteOr(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Determine whether the active aircraft is a helicopter.
 */
export function isHelicopterAircraft(aircraftId, aircraftConfig = null) {
  if (aircraftId === 'MD500') return true;
  if (!aircraftConfig) return false;
  return aircraftConfig.type === 'helicopter'
    || aircraftConfig.category === 'helicopter'
    || aircraftConfig.isHelicopter === true;
}

/**
 * Project world horizontal linear velocity (m/s) into the aircraft's
 * yaw-aligned horizontal frame (forward, right) in knots.
 * Uses only the heading projection of the quaternion so pitch/roll
 * tilt does not contaminate hover drift readings.
 */
export function computeBodyHorizontalVelocityKt(linearVelocity, quaternion) {
  if (!linearVelocity) {
    return { forwardKt: 0, rightKt: 0, speedKt: 0 };
  }
  const vx = finiteOr(linearVelocity.x ?? linearVelocity[0]);
  const vz = finiteOr(linearVelocity.z ?? linearVelocity[2]);
  const speedMps = Math.hypot(vx, vz);
  if (!quaternion || speedMps < 1e-6) {
    return { forwardKt: 0, rightKt: 0, speedKt: speedMps * MPS_TO_KT };
  }

  const qx = finiteOr(quaternion.x ?? quaternion[0]);
  const qy = finiteOr(quaternion.y ?? quaternion[1]);
  const qz = finiteOr(quaternion.z ?? quaternion[2]);
  const qw = finiteOr(quaternion.w ?? quaternion[3], 1);

  // Forward axis (0, 0, -1) rotated by quaternion, projected onto XZ plane.
  let fx = -2 * (qx * qz + qw * qy);
  let fz = -(1 - 2 * (qx * qx + qy * qy));
  const fLen = Math.hypot(fx, fz);
  if (fLen < 1e-6) {
    return { forwardKt: 0, rightKt: 0, speedKt: speedMps * MPS_TO_KT };
  }
  fx /= fLen;
  fz /= fLen;

  // Right axis in Y-up, -Z-forward frame: forward x up = (fx, 0, fz) x (0, 1, 0) = (-fz, 0, fx).
  const rx = -fz;
  const rz = fx;

  const forwardKt = (vx * fx + vz * fz) * MPS_TO_KT;
  const rightKt = (vx * rx + vz * rz) * MPS_TO_KT;
  return {
    forwardKt,
    rightKt,
    speedKt: speedMps * MPS_TO_KT,
  };
}

/**
 * Detect simplified Vortex Ring State (VRS) caution envelope:
 * airborne, outside immediate ground buffer, low horizontal speed,
 * and descending rapidly into own downwash.
 */
export function computeVrsCaution({
  iasKnots = 0,
  groundSpeedKnots = 0,
  vsiFpm = 0,
  agl = 0,
  onGround = false,
} = {}) {
  if (onGround) return false;
  if (finiteOr(agl) <= 3) return false;
  const horizontalKt = Math.max(finiteOr(iasKnots), finiteOr(groundSpeedKnots));
  return horizontalKt < 25 && finiteOr(vsiFpm) < -500;
}

/**
 * Compute pixel positions for the helicopter torque, dual-tachometer, and
 * radar-altimeter HUD clusters.
 *
 * In portrait (`hug === true`), both clusters move above the side tapes so
 * they never collide with the bottom touch controls (`COLL + YAW` slider on
 * the left and `TRIM / SAS / YAW-A / ROT` pills on the right).
 */
export function computeHelicopterHudLayout({
  speedX,
  altX,
  tapeY,
  tapeHalfH,
  tapeHalfW,
  scale,
  small,
  font,
  hug = false,
  height = 844,
}) {
  const barW = Math.max(8, 10 * scale);
  const barH = hug
    ? Math.max(44, Math.min(62, tapeHalfH * 0.44))
    : Math.max(66, Math.min(118, tapeHalfH * 0.92));

  if (hug) {
    const tapeTop = tapeY - tapeHalfH;
    // Leave room for the value + COL lines directly under the bars.
    const barBottom = tapeTop - small * 3.1;
    const minTop = height * 0.175;
    const barTop = Math.max(minTop, barBottom - barH);
    const effectiveBarH = Math.max(28, barBottom - barTop);
    const tachCenterX = Math.max(barW * 2, speedX - barW * 1.9);
    const trqCenterX = speedX + barW * 2.1;
    const radY = tapeTop - small * 1.35;
    return Object.freeze({
      barW,
      barH: effectiveBarH,
      barTop,
      barBottom,
      trqCenterX,
      tachCenterX,
      radY,
      radStackDir: -1,
    });
  }

  const trqCenterX = Math.max(barW * 3, speedX - tapeHalfW - 22 * scale);
  const tachCenterX = Math.max(barW * 2, trqCenterX - barW * 3.1);
  const barBottom = tapeY + barH * 0.5;
  const barTop = barBottom - barH;
  const radY = tapeY + tapeHalfH + 20 + font * 1.35;
  return Object.freeze({
    barW,
    barH,
    barTop,
    barBottom,
    trqCenterX,
    tachCenterX,
    radY,
    radStackDir: 1,
    altX,
  });
}

/**
 * Compute normalized state for the four MD500 helicopter HUD indicators:
 * 1. Torque gauge (`torque`)
 * 2. Dual tachometer (`rotor`: NR / N2)
 * 3. Low-speed hover drift vector (`hover`)
 * 4. Radar altimeter & VRS caution (`radalt`)
 */
export function computeHelicopterHudState(telemetry = {}, {
  linearVelocity = null,
  quaternion = null,
} = {}) {
  const torquePct = clamp(finiteOr(telemetry.torquePct), 0, 120);
  const collectivePct = clamp(finiteOr(telemetry.throttle) * 100, 0, 100);
  const hoverEstRaw = telemetry.hoverCollectiveEst;
  const hoverEstPct = Number.isFinite(hoverEstRaw) ? clamp(hoverEstRaw * 100, 0, 100) : null;
  const torqueLevel = torquePct >= 95 ? 'warning' : torquePct >= 85 ? 'caution' : 'normal';

  const engineOn = telemetry.engineOn !== false;
  const nrPct = clamp(finiteOr(telemetry.rotorRpmPct), 0, 120);
  const n2Raw = telemetry.engine1?.n2;
  const n2Pct = Number.isFinite(n2Raw)
    ? clamp(n2Raw, 0, 120)
    : (engineOn ? nrPct : 0);
  const nrLevel = (nrPct < 90 || nrPct > 107)
    ? 'warning'
    : (nrPct < 95 || nrPct > 103)
      ? 'caution'
      : 'normal';

  const bodyVel = computeBodyHorizontalVelocityKt(linearVelocity, quaternion);
  const speedKt = linearVelocity
    ? bodyVel.speedKt
    : Math.max(0, finiteOr(telemetry.groundSpeedKnots, finiteOr(telemetry.iasKnots)));
  const hoverAlpha = speedKt <= HOVER_FULL_ALPHA_KT
    ? 1
    : speedKt >= HOVER_FADE_OUT_KT
      ? 0
      : (HOVER_FADE_OUT_KT - speedKt) / (HOVER_FADE_OUT_KT - HOVER_FULL_ALPHA_KT);
  const normScale = HOVER_FULL_SCALE_KT;
  const rawNx = bodyVel.rightKt / normScale;
  const rawNy = -bodyVel.forwardKt / normScale;
  const mag = Math.hypot(rawNx, rawNy);
  const clampedScale = mag > 1 ? 1 / mag : 1;

  const aglM = Math.max(0, finiteOr(telemetry.agl));
  const aglFt = Number.isFinite(telemetry.radioAltFt)
    ? Math.max(0, telemetry.radioAltFt)
    : aglM * M_TO_FT;
  const onGround = Boolean(telemetry.onGround);
  const radaltLevel = onGround
    ? 'normal'
    : aglFt <= 50
      ? 'warning'
      : aglFt <= 150
        ? 'caution'
        : 'normal';
  const vrsCaution = computeVrsCaution({
    iasKnots: telemetry.iasKnots,
    groundSpeedKnots: speedKt,
    vsiFpm: telemetry.vsiFpm,
    agl: aglM,
    onGround,
  });

  return Object.freeze({
    torque: Object.freeze({
      pct: torquePct,
      barFrac: clamp(torquePct / 100, 0, 1),
      collectivePct,
      hoverEstPct,
      level: torqueLevel,
    }),
    rotor: Object.freeze({
      nrPct,
      n2Pct,
      nrFrac: clamp(nrPct / TACH_SCALE_MAX_PCT, 0, 1),
      n2Frac: clamp(n2Pct / TACH_SCALE_MAX_PCT, 0, 1),
      level: nrLevel,
      engineOn,
      split: Math.abs(nrPct - n2Pct) > 4,
    }),
    hover: Object.freeze({
      visible: hoverAlpha > 0.01,
      alpha: hoverAlpha,
      forwardKt: bodyVel.forwardKt,
      rightKt: bodyVel.rightKt,
      speedKt,
      normX: rawNx * clampedScale,
      normY: rawNy * clampedScale,
    }),
    radalt: Object.freeze({
      aglM,
      aglFt,
      onGround,
      showNumeric: onGround || aglFt <= RADALT_MAX_FT,
      inGroundEffect: !onGround && finiteOr(telemetry.groundEffect, 1) > 1.03,
      level: radaltLevel,
      vrsCaution,
    }),
  });
}
