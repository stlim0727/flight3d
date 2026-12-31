import * as THREE from 'three';

export const CINEMATIC_SHOTS = Object.freeze({
  TELEPHOTO_FLYBY: 'telephoto_flyby',
  DYNAMIC_ORBIT_DOLLY: 'dynamic_orbit_dolly',
  WINGTIP_ACTION: 'wingtip_action',
  HIGH_G_BANK_HERO: 'high_g_bank_hero',
  TERRAIN_CANYON_SKIM: 'terrain_canyon_skim',
  TOUCHDOWN_SPOTTER: 'touchdown_spotter',
  LEAD_IN_TRACKING: 'lead_in_tracking',
  COCKPIT_HERO: 'cockpit_hero',
  MISSILE_LAUNCH: 'missile_launch',
  MISSILE_TRACK: 'missile_track',
  BANDIT_POV: 'bandit_pov',
  DOGFIGHT_PLAYER_TO_BANDIT: 'dogfight_player_to_bandit',
  DOGFIGHT_BANDIT_TO_PLAYER: 'dogfight_bandit_to_player',
  DOGFIGHT_FLYBY_PLAYER: 'dogfight_flyby_player',
  DOGFIGHT_FLYBY_BANDIT: 'dogfight_flyby_bandit',
  MISSILE_FLYBY_BANDIT: 'missile_flyby_bandit',
});

export const MISSILE_POV_ENTRY_RANGE_M = 1600;

const WORLD_UP = Object.freeze(new THREE.Vector3(0, 1, 0));
const TMP_FWD_H = new THREE.Vector3();
const TMP_RIGHT_H = new THREE.Vector3();
const TMP_VEC_A = new THREE.Vector3();
const TMP_VEC_B = new THREE.Vector3();
const TMP_VEC_C = new THREE.Vector3();
const TMP_VEC_D = new THREE.Vector3();
const TMP_LOOK_A = new THREE.Vector3();
const TMP_LOCAL_POS = new THREE.Vector3();
const TMP_LOCAL_LOOK = new THREE.Vector3();

function computeHorizBasis(forwardVec, outFwdH, outRightH) {
  outFwdH.set(forwardVec.x, 0, forwardVec.z);
  if (outFwdH.lengthSq() > 0.001) outFwdH.normalize();
  else outFwdH.set(0, 0, -1);
  outRightH.set(-outFwdH.z, 0, outFwdH.x);
}

function clampGroundY(pos, queryGroundHeight, minClearance) {
  const gh = Math.max(0, queryGroundHeight(pos.x, pos.z));
  if (pos.y < gh + minClearance) pos.y = gh + minClearance;
}

function resolveLateralSign(originPos, secondaryPos, rightH) {
  if (!secondaryPos) return Math.random() > 0.5 ? 1 : -1;
  TMP_VEC_A.set(secondaryPos.x - originPos.x, 0, secondaryPos.z - originPos.z);
  return TMP_VEC_A.dot(rightH) >= 0 ? -1 : 1;
}

function ensureFlybyAnchor(director, spec) {
  if (director.flybySet && director.flybyWorldPos.lengthSq() >= 1) return;
  const {
    originPos,
    fwdH,
    rightH,
    aheadDist,
    lateralDist,
    lateralSign,
    queryGroundHeight,
    minAboveGround,
    altOffset,
    lockToGround,
  } = spec;
  const targetX = originPos.x + fwdH.x * aheadDist + rightH.x * lateralSign * lateralDist;
  const targetZ = originPos.z + fwdH.z * aheadDist + rightH.z * lateralSign * lateralDist;
  const gh = Math.max(0, queryGroundHeight(targetX, targetZ));
  const targetY = lockToGround
    ? gh + minAboveGround
    : Math.max(gh + minAboveGround, originPos.y + altOffset);
  director.flybyWorldPos.set(targetX, targetY, targetZ);
  director.flybySet = true;
  director.camPos.copy(director.flybyWorldPos);
}

function stepFlybyPosition(director, ctx, out, minFloor, driftRate = 0) {
  if (driftRate !== 0) {
    director.flybyWorldPos.y += driftRate * ctx.safeDt;
  }
  out.targetCamPos.copy(director.flybyWorldPos);
  clampGroundY(out.targetCamPos, ctx.queryGroundHeight, minFloor);
  director.camPos.copy(out.targetCamPos);
}

function maybeTriggerFlybyExit(director, subjectPos, fwdH, currentDist, opts) {
  const { minShotTime = 0, passedThreshold, minDist, maxDist, maxTimer = Infinity } = opts;
  if (director.shotTimer < minShotTime) return;
  TMP_VEC_D.copy(subjectPos).sub(director.camPos);
  const passedAhead = TMP_VEC_D.dot(fwdH);
  if (
    passedAhead > passedThreshold
    || currentDist < minDist
    || currentDist > maxDist
    || director.shotTimer > maxTimer
  ) {
    director.shotTimer = director.maxShotDuration;
  }
}

function resolveFlybyBandit(director, planePos, targets) {
  if (!director.flybySet || director.flybyWorldPos.lengthSq() < 1) {
    director.flybyTarget = director.nearestAliveTargetToPoint(planePos, targets);
  }
  let bandit = director.flybyTarget;
  if (!bandit || !bandit.alive) {
    bandit = director.nearestAliveTargetToPoint(planePos, targets);
    director.flybyTarget = bandit;
  }
  return bandit;
}

function fallbackDogfightChase(ctx, out) {
  out.targetCamPos.copy(ctx.planePos)
    .addScaledVector(ctx.forward, -22.0)
    .addScaledVector(ctx.right, 6.0)
    .addScaledVector(WORLD_UP, 4.5);
  out.targetLook.copy(ctx.planePos);
  out.targetUp.copy(WORLD_UP);
  out.targetFov = 52.0;
}

/**
 * Shared dual-subject flyby framing used by player-bandit and bandit-missile flybys.
 * Keeps the foreground subject guaranteed inside the viewport while bounding the background subject.
 */
export function frameDualSubjectFlyby(camPos, primaryLook, secondaryPos, opts, out) {
  const {
    weightNearDist = 45.0,
    maxWeight = 0.24,
    minDualFov = 42.0,
    decoySpread = 0,
    noSecondaryLerpTarget = null,
  } = opts;

  TMP_VEC_A.copy(primaryLook).sub(camPos);
  const currentDist = TMP_VEC_A.length();
  const dirToPrimary = TMP_VEC_B.copy(TMP_VEC_A);
  if (currentDist > 1e-6) dirToPrimary.divideScalar(currentDist);
  else dirToPrimary.set(0, 0, -1);

  if (secondaryPos) {
    TMP_VEC_C.copy(secondaryPos).sub(camPos);
    if (TMP_VEC_C.lengthSq() > 1e-6) TMP_VEC_C.normalize();
    else TMP_VEC_C.copy(dirToPrimary);

    if (dirToPrimary.angleTo(TMP_VEC_C) < Math.PI * 0.55) {
      const angularWeight = currentDist > weightNearDist
        ? maxWeight
        : THREE.MathUtils.clamp((currentDist / 180.0) * maxWeight, 0.04, maxWeight);
      TMP_VEC_D.copy(dirToPrimary).lerp(TMP_VEC_C, angularWeight).normalize();
      out.targetLook.copy(camPos).addScaledVector(TMP_VEC_D, Math.max(currentDist, 50.0));

      const maxAngleDeg = (Math.max(TMP_VEC_D.angleTo(dirToPrimary), TMP_VEC_D.angleTo(TMP_VEC_C)) * 180) / Math.PI;
      const passWiden = Math.max(0, 140.0 - currentDist) * 0.18 + decoySpread * 0.06;
      out.targetFov = THREE.MathUtils.clamp(Math.max(minDualFov, maxAngleDeg * 2.25 + 6.0) + passWiden, minDualFov, 78.0);
      return currentDist;
    }

    out.targetLook.copy(primaryLook);
    out.targetFov = THREE.MathUtils.clamp(38.0 + Math.max(0, 160.0 - currentDist) * 0.18 + decoySpread * 0.06, 38.0, 68.0);
    return currentDist;
  }

  out.targetLook.copy(primaryLook);
  if (noSecondaryLerpTarget) {
    out.targetLook.lerp(noSecondaryLerpTarget, 0.2);
    out.targetFov = THREE.MathUtils.clamp(44.0 + Math.max(0, 140.0 - currentDist) * 0.18, 44.0, 68.0);
  } else {
    out.targetFov = THREE.MathUtils.clamp(38.0 + Math.max(0, 160.0 - currentDist) * 0.18, 38.0, 68.0);
  }
  return currentDist;
}

function handleTelephotoFlyby(director, ctx, out) {
  computeHorizBasis(ctx.forward, TMP_FWD_H, TMP_RIGHT_H);
  const lateralDist = Math.max(28.0, (director.wingspan ?? 35.8) * 0.85);
  ensureFlybyAnchor(director, {
    originPos: ctx.planePos,
    fwdH: TMP_FWD_H,
    rightH: TMP_RIGHT_H,
    aheadDist: ctx.onGround ? 85.0 : 220.0,
    lateralDist,
    lateralSign: Math.random() > 0.5 ? 1 : -1,
    queryGroundHeight: ctx.queryGroundHeight,
    minAboveGround: ctx.onGround ? 2.2 : 5.0,
    altOffset: -6.0,
    lockToGround: ctx.onGround,
  });

  stepFlybyPosition(director, ctx, out, 2.0, 0.25);
  const currentDist = director.camPos.distanceTo(ctx.planePos);
  out.targetFov = THREE.MathUtils.clamp(32.0 + Math.max(0, 180.0 - currentDist) * 0.16, 32.0, 56.0);
  out.targetLook.copy(ctx.planePos).addScaledVector(ctx.up, 1.2);
  out.targetUp.copy(WORLD_UP);
  maybeTriggerFlybyExit(director, ctx.planePos, TMP_FWD_H, currentDist, {
    passedThreshold: 18.0,
    minDist: 12.0,
    maxDist: 420.0,
  });
}

function handleDynamicOrbitDolly(director, ctx, out) {
  out.isChasingDolly = true;
  director.orbitAngle += director.orbitSpeed * ctx.safeDt;
  out.targetFov = 50.0;

  const progress = Math.min(1.0, director.shotTimer / director.maxShotDuration);
  const radius = director.orbitRadius + Math.sin(progress * Math.PI) * 8.0;
  const elev = director.orbitHeight + Math.sin(progress * Math.PI * 2) * 3.5;

  out.targetCamPos.copy(ctx.planePos)
    .addScaledVector(ctx.right, Math.cos(director.orbitAngle) * radius)
    .addScaledVector(ctx.forward, Math.sin(director.orbitAngle) * radius)
    .addScaledVector(ctx.up, elev);
  clampGroundY(out.targetCamPos, ctx.queryGroundHeight, 3.0);

  const dutchTilt = Math.sin(director.orbitAngle) * 0.08;
  out.targetUp.copy(WORLD_UP).addScaledVector(ctx.right, dutchTilt).normalize();
  out.targetLook.copy(ctx.planePos).addScaledVector(ctx.up, 1.2);
}

function resolveWingtipLocalMount(director) {
  const wingspanOffset = (director.wingspan ?? 35.8) * 0.48;
  if (director.wingHardpointIndex === 0) {
    TMP_LOCAL_POS.set(-wingspanOffset, 0.6, -1.0);
    TMP_LOCAL_LOOK.set(0, 0.4, 1.0);
    return;
  }
  if (director.wingHardpointIndex === 1) {
    TMP_LOCAL_POS.set(wingspanOffset, 0.6, -1.0);
    TMP_LOCAL_LOOK.set(0, 0.4, 1.0);
    return;
  }
  if (director.wingHardpointIndex === 2) {
    const tailZ = (director.fuselageLength ?? 39.0) * 0.31;
    const tailY = (director.fuselageRadiusY ?? 2.1) + ((director.tailFinHeight ?? 6.0) * 0.42);
    TMP_LOCAL_POS.set(0, tailY, tailZ);
    TMP_LOCAL_LOOK.set(0, tailY * 0.1, -25.0);
    return;
  }
  if (director.gearCamOffset) {
    TMP_LOCAL_POS.copy(director.gearCamOffset);
    if (director.gearLookTarget) TMP_LOCAL_LOOK.copy(director.gearLookTarget);
    else TMP_LOCAL_LOOK.set(0, -1.0, -1.0);
    return;
  }
  TMP_LOCAL_POS.set(2.0, -2.5, 4.0);
  TMP_LOCAL_LOOK.set(-0.5, -1.8, -2.0);
}

function handleWingtipAction(director, ctx, out) {
  out.isRigidMount = true;
  out.targetFov = 72.0;
  resolveWingtipLocalMount(director);

  out.targetCamPos.copy(ctx.planePos)
    .addScaledVector(ctx.right, TMP_LOCAL_POS.x)
    .addScaledVector(ctx.up, TMP_LOCAL_POS.y)
    .addScaledVector(ctx.forward, -TMP_LOCAL_POS.z);
  out.targetLook.copy(ctx.planePos)
    .addScaledVector(ctx.right, TMP_LOCAL_LOOK.x)
    .addScaledVector(ctx.up, TMP_LOCAL_LOOK.y)
    .addScaledVector(ctx.forward, -TMP_LOCAL_LOOK.z);

  const shakeMag = (ctx.ias / 400.0) * 0.025;
  out.targetCamPos
    .addScaledVector(ctx.right, Math.sin(director.totalTimer * 42.0) * shakeMag)
    .addScaledVector(ctx.up, Math.cos(director.totalTimer * 58.0) * shakeMag);
  out.targetUp.copy(ctx.up);
}

function handleHighGBankHero(director, ctx, out) {
  out.isChasingDolly = true;
  out.targetFov = 58.0;
  const bankSign = ctx.rollDeg >= 0 ? 1 : -1;

  out.targetCamPos.copy(ctx.planePos)
    .addScaledVector(ctx.right, -bankSign * 24.0)
    .addScaledVector(ctx.forward, -20.0)
    .addScaledVector(ctx.up, 8.5);
  clampGroundY(out.targetCamPos, ctx.queryGroundHeight, 3.0);

  const partialRollRad = THREE.MathUtils.degToRad(ctx.rollDeg) * 0.30;
  out.targetUp.copy(WORLD_UP).addScaledVector(ctx.right, Math.sin(partialRollRad)).normalize();

  const gShake = Math.max(0, ctx.gForce - 1.0) * 0.035;
  out.targetCamPos.x += Math.sin(director.totalTimer * 50.0) * gShake;
  out.targetCamPos.y += Math.cos(director.totalTimer * 65.0) * gShake;
  out.targetLook.copy(ctx.planePos).addScaledVector(ctx.up, 1.2);
}

function handleTerrainCanyonSkim(director, ctx, out) {
  computeHorizBasis(ctx.forward, TMP_FWD_H, TMP_RIGHT_H);
  const lateralDist = Math.max(26.0, (director.wingspan ?? 35.8) * 0.80);
  ensureFlybyAnchor(director, {
    originPos: ctx.planePos,
    fwdH: TMP_FWD_H,
    rightH: TMP_RIGHT_H,
    aheadDist: 140.0,
    lateralDist,
    lateralSign: Math.random() > 0.5 ? 1 : -1,
    queryGroundHeight: ctx.queryGroundHeight,
    minAboveGround: 3.0,
    altOffset: -3.0,
    lockToGround: false,
  });

  stepFlybyPosition(director, ctx, out, 2.5, 0);
  const currentDist = director.camPos.distanceTo(ctx.planePos);
  out.targetFov = THREE.MathUtils.clamp(38.0 + Math.max(0, 140.0 - currentDist) * 0.15, 38.0, 58.0);
  out.targetLook.copy(ctx.planePos).addScaledVector(ctx.up, 1.2);
  out.targetUp.copy(WORLD_UP);
  maybeTriggerFlybyExit(director, ctx.planePos, TMP_FWD_H, currentDist, {
    passedThreshold: 18.0,
    minDist: 10.0,
    maxDist: 350.0,
  });
}

function handleTouchdownSpotter(director, ctx, out) {
  computeHorizBasis(ctx.forward, TMP_FWD_H, TMP_RIGHT_H);
  const lateralDist = Math.max(24.0, (director.wingspan ?? 35.8) * 0.70);
  ensureFlybyAnchor(director, {
    originPos: ctx.planePos,
    fwdH: TMP_FWD_H,
    rightH: TMP_RIGHT_H,
    aheadDist: 55.0,
    lateralDist,
    lateralSign: Math.random() > 0.5 ? 1 : -1,
    queryGroundHeight: ctx.queryGroundHeight,
    minAboveGround: 2.2,
    altOffset: 0,
    lockToGround: true,
  });

  stepFlybyPosition(director, ctx, out, 1.8, 0);
  out.targetFov = 42.0;
  out.targetLook.copy(ctx.planePos).addScaledVector(ctx.up, 0.6);
  out.targetUp.copy(WORLD_UP);
  const currentDist = director.camPos.distanceTo(ctx.planePos);
  maybeTriggerFlybyExit(director, ctx.planePos, TMP_FWD_H, currentDist, {
    passedThreshold: 16.0,
    minDist: 10.0,
    maxDist: Infinity,
    maxTimer: 4.5,
  });
}

function handleLeadInTracking(_director, ctx, out) {
  out.isChasingDolly = true;
  out.targetFov = 52.0;
  out.targetCamPos.copy(ctx.planePos)
    .addScaledVector(ctx.forward, 32.0)
    .addScaledVector(ctx.up, 3.5)
    .addScaledVector(ctx.right, 4.0);
  clampGroundY(out.targetCamPos, ctx.queryGroundHeight, 3.0);
  out.targetLook.copy(ctx.planePos).addScaledVector(ctx.up, 1.0);
  out.targetUp.copy(WORLD_UP).addScaledVector(ctx.up, 0.15).normalize();
}

function handleMissileLaunch(director, ctx, out) {
  out.isRigidMount = true;
  out.targetFov = 55.0;
  const missilePos = director.missileSequence?.lastMissilePos ?? ctx.planePos;
  if (director.missileSequence && director.missileSequence.stationSide == null) {
    TMP_VEC_A.copy(missilePos).sub(ctx.planePos);
    if (TMP_VEC_A.lengthSq() > 1e-6) {
      director.missileSequence.stationSide = TMP_VEC_A.dot(ctx.right) >= 0 ? 1 : -1;
    }
  }
  const stationSide = director.missileSequence?.stationSide ?? 1;
  out.targetCamPos.copy(ctx.planePos)
    .addScaledVector(ctx.right, stationSide * 11.0)
    .addScaledVector(ctx.up, 3.2)
    .addScaledVector(ctx.forward, -5.0);
  out.targetLook.copy(ctx.planePos).addScaledVector(ctx.up, 0.8).addScaledVector(ctx.forward, 9.0);
  out.targetUp.copy(ctx.up);
}

function handleMissileTrack(director, ctx, out) {
  out.isRigidMount = true;
  out.targetFov = 70.0;
  const sequence = director.missileSequence;
  const missilePos = sequence?.lastMissilePos ?? ctx.planePos;
  if (sequence?.missile?.velocity) {
    TMP_VEC_A.copy(sequence.missile.velocity).normalize();
  } else {
    TMP_VEC_A.set(0, 0, -1);
  }
  if (TMP_VEC_A.lengthSq() > 1e-6) {
    director.missileChaseDir.lerp(TMP_VEC_A, 1 - Math.exp(-ctx.safeDt * 12.0)).normalize();
  }
  const dir = director.missileChaseDir;
  TMP_VEC_B.crossVectors(dir, WORLD_UP);
  if (TMP_VEC_B.lengthSq() < 1e-4) TMP_VEC_B.set(1, 0, 0);
  else TMP_VEC_B.normalize();
  TMP_VEC_C.crossVectors(TMP_VEC_B, dir).normalize();

  out.targetCamPos.copy(missilePos)
    .addScaledVector(dir, 0.20)
    .addScaledVector(TMP_VEC_B, 0.36)
    .addScaledVector(TMP_VEC_C, 0.36);
  out.targetLook.copy(missilePos).addScaledVector(dir, 60.0);
  out.targetUp.copy(TMP_VEC_C);
}

function handleBanditImpactPov(sequence, targetPos, bearing, out) {
  TMP_VEC_C.set(0, 0, 0);
  if (sequence.target?.velocity && sequence.target.velocity.lengthSq() > 1) {
    TMP_VEC_C.set(sequence.target.velocity.x, 0, sequence.target.velocity.z);
  }
  if (TMP_VEC_C.lengthSq() < 1e-2 && sequence.hitPos) {
    TMP_VEC_C.copy(targetPos).sub(sequence.hitPos);
    TMP_VEC_C.y = 0;
  }
  if (TMP_VEC_C.lengthSq() < 1e-2) TMP_VEC_C.copy(bearing);
  else TMP_VEC_C.normalize();

  TMP_VEC_D.set(-TMP_VEC_C.z, 0, TMP_VEC_C.x);
  out.targetCamPos.copy(targetPos)
    .addScaledVector(TMP_VEC_C, 22.0)
    .addScaledVector(TMP_VEC_D, 26.0)
    .addScaledVector(WORLD_UP, 8.0);
  out.targetLook.copy(targetPos)
    .addScaledVector(TMP_VEC_C, -14.0)
    .addScaledVector(WORLD_UP, 1.5);
  out.targetFov = 54.0;
  out.targetUp.copy(WORLD_UP);
}

function handleBanditPov(director, ctx, out) {
  out.isRigidMount = true;
  const sequence = director.missileSequence;
  const targetPos = sequence?.lastTargetPos
    ?? director.resolveTargetPosition(sequence?.target, Boolean(sequence?.hitDetected))
    ?? ctx.planePos;
  const missilePos = sequence?.lastMissilePos ?? targetPos;

  TMP_VEC_A.copy(missilePos).sub(targetPos);
  TMP_VEC_A.y = 0;
  const horizontal = TMP_VEC_A.length();
  if (horizontal > 1e-2) {
    TMP_VEC_A.divideScalar(horizontal);
    TMP_VEC_B.set(-TMP_VEC_A.z, 0, TMP_VEC_A.x);
  } else {
    TMP_VEC_A.set(0, 0, -1);
    TMP_VEC_B.set(1, 0, 0);
  }

  if (sequence?.hitDetected) {
    handleBanditImpactPov(sequence, targetPos, TMP_VEC_A, out);
    return;
  }

  const range = missilePos.distanceTo(targetPos);
  const decoys = director.collectBanditDecoys(sequence?.target, targetPos);
  const backM = 18.0 + THREE.MathUtils.clamp(range * 0.006, 0, 14.0) + decoys.spread * 0.25;
  const sideM = 7.0 + THREE.MathUtils.clamp(range * 0.002, 0, 4.0) + decoys.spread * 0.10;

  out.targetCamPos.copy(targetPos)
    .addScaledVector(TMP_VEC_A, -backM)
    .addScaledVector(TMP_VEC_B, sideM)
    .addScaledVector(WORLD_UP, 5.0 + decoys.spread * 0.06);
  out.targetLook.copy(targetPos).addScaledVector(TMP_VEC_A, 6.0).addScaledVector(WORLD_UP, 1.0);
  if (decoys.centroid) out.targetLook.lerp(decoys.centroid, 0.18);

  out.targetFov = THREE.MathUtils.clamp(46.0 + decoys.spread * 0.08, 46.0, 60.0);
  const proximity = THREE.MathUtils.clamp(1 - range / MISSILE_POV_ENTRY_RANGE_M, 0, 1);
  const shake = proximity * 0.05;
  out.targetCamPos.x += Math.sin(director.totalTimer * 47.0) * shake;
  out.targetCamPos.y += Math.cos(director.totalTimer * 61.0) * shake;
  out.targetUp.copy(WORLD_UP);
}

function handleDogfightPlayerToBandit(director, ctx, out) {
  out.isChasingDolly = true;
  out.targetFov = 52.0;
  const observingCrash = Boolean(director.crashObserveTarget && director.crashObserveTimer > 0);
  const bandit = observingCrash
    ? director.crashObserveTarget
    : director.nearestAliveTargetToPoint(ctx.planePos, ctx.targets);
  const banditPos = director.resolveTargetPosition(bandit, observingCrash);

  if (banditPos) {
    TMP_VEC_A.copy(banditPos).sub(ctx.planePos);
    if (TMP_VEC_A.lengthSq() > 1e-4) TMP_VEC_A.normalize();
    else TMP_VEC_A.copy(ctx.forward);
    TMP_VEC_B.crossVectors(TMP_VEC_A, WORLD_UP);
    if (TMP_VEC_B.lengthSq() < 1e-4) TMP_VEC_B.copy(ctx.right);
    else TMP_VEC_B.normalize();

    out.targetCamPos.copy(ctx.planePos)
      .addScaledVector(TMP_VEC_A, -20.0)
      .addScaledVector(TMP_VEC_B, 6.5)
      .addScaledVector(WORLD_UP, 4.2);
    out.targetLook.copy(banditPos);
  } else {
    out.targetCamPos.copy(ctx.planePos)
      .addScaledVector(ctx.forward, -22.0)
      .addScaledVector(ctx.right, 6.0)
      .addScaledVector(WORLD_UP, 4.5);
    out.targetLook.copy(ctx.planePos).addScaledVector(ctx.forward, 60.0);
  }
  out.targetUp.copy(WORLD_UP);
}

function handleDogfightBanditToPlayer(director, ctx, out) {
  out.isRigidMount = true;
  out.targetFov = 52.0;
  const bandit = director.nearestAliveTargetToPoint(ctx.planePos, ctx.targets);
  const banditPos = director.resolveTargetPosition(bandit);

  if (banditPos) {
    TMP_VEC_A.copy(ctx.planePos).sub(banditPos);
    if (TMP_VEC_A.lengthSq() > 1e-4) TMP_VEC_A.normalize();
    else TMP_VEC_A.copy(ctx.forward).negate();
    TMP_VEC_B.crossVectors(TMP_VEC_A, WORLD_UP);
    if (TMP_VEC_B.lengthSq() < 1e-4) TMP_VEC_B.set(1, 0, 0);
    else TMP_VEC_B.normalize();

    const decoys = director.collectBanditDecoys(bandit, banditPos);
    out.targetCamPos.copy(banditPos)
      .addScaledVector(TMP_VEC_A, -(20.0 + decoys.spread * 0.22))
      .addScaledVector(TMP_VEC_B, 6.5 + decoys.spread * 0.08)
      .addScaledVector(WORLD_UP, 4.2 + decoys.spread * 0.05);
    out.targetLook.copy(ctx.planePos);
    if (decoys.centroid) {
      out.targetFov = THREE.MathUtils.clamp(52.0 + decoys.spread * 0.06, 52.0, 62.0);
    }
  } else {
    out.targetCamPos.copy(ctx.planePos)
      .addScaledVector(ctx.forward, 26.0)
      .addScaledVector(ctx.right, 5.0)
      .addScaledVector(WORLD_UP, 4.0);
    out.targetLook.copy(ctx.planePos);
  }
  out.targetUp.copy(WORLD_UP);
}

function handleDogfightFlybyPlayer(director, ctx, out) {
  const bandit = resolveFlybyBandit(director, ctx.planePos, ctx.targets);
  const banditPos = director.resolveTargetPosition(bandit);
  computeHorizBasis(ctx.forward, TMP_FWD_H, TMP_RIGHT_H);

  const speedMps = Math.max(60.0, (ctx.flightState.iasKnots ?? 250) * 0.514444);
  ensureFlybyAnchor(director, {
    originPos: ctx.planePos,
    fwdH: TMP_FWD_H,
    rightH: TMP_RIGHT_H,
    aheadDist: THREE.MathUtils.clamp(speedMps * 0.75, 80.0, 180.0),
    lateralDist: Math.max(20.0, Math.min(36.0, (director.wingspan ?? 15.0) * 1.6)),
    lateralSign: resolveLateralSign(ctx.planePos, banditPos, TMP_RIGHT_H),
    queryGroundHeight: ctx.queryGroundHeight,
    minAboveGround: 4.0,
    altOffset: -3.0,
    lockToGround: false,
  });

  stepFlybyPosition(director, ctx, out, 2.5, 0.20);
  TMP_LOOK_A.copy(ctx.planePos).addScaledVector(ctx.up, 1.0);
  const currentDist = frameDualSubjectFlyby(director.camPos, TMP_LOOK_A, banditPos, {
    weightNearDist: 45.0,
    maxWeight: 0.24,
    minDualFov: 42.0,
  }, out);
  out.targetUp.copy(WORLD_UP);
  maybeTriggerFlybyExit(director, ctx.planePos, TMP_FWD_H, currentDist, {
    minShotTime: 1.2,
    passedThreshold: 22.0,
    minDist: 8.0,
    maxDist: 450.0,
  });
}

function handleDogfightFlybyBandit(director, ctx, out) {
  const bandit = resolveFlybyBandit(director, ctx.planePos, ctx.targets);
  const banditPos = director.resolveTargetPosition(bandit);
  if (!bandit || !banditPos) {
    fallbackDogfightChase(ctx, out);
    return;
  }

  computeHorizBasis(director.resolveTargetForward(bandit), TMP_FWD_H, TMP_RIGHT_H);
  const banditSpeed = (bandit.velocity && bandit.velocity.lengthSq() > 1.0) ? bandit.velocity.length() : 180.0;
  ensureFlybyAnchor(director, {
    originPos: banditPos,
    fwdH: TMP_FWD_H,
    rightH: TMP_RIGHT_H,
    aheadDist: THREE.MathUtils.clamp(banditSpeed * 0.75, 80.0, 180.0),
    lateralDist: 26.0,
    lateralSign: resolveLateralSign(banditPos, ctx.planePos, TMP_RIGHT_H),
    queryGroundHeight: ctx.queryGroundHeight,
    minAboveGround: 4.0,
    altOffset: -3.0,
    lockToGround: false,
  });

  stepFlybyPosition(director, ctx, out, 2.5, 0.20);
  const decoys = director.collectBanditDecoys(bandit, banditPos);
  TMP_LOOK_A.copy(banditPos);
  if (decoys.centroid) TMP_LOOK_A.lerp(decoys.centroid, 0.15);

  const currentDist = frameDualSubjectFlyby(director.camPos, TMP_LOOK_A, ctx.planePos, {
    weightNearDist: 45.0,
    maxWeight: 0.24,
    minDualFov: 42.0,
    decoySpread: decoys.spread,
  }, out);
  out.targetUp.copy(WORLD_UP);
  maybeTriggerFlybyExit(director, banditPos, TMP_FWD_H, currentDist, {
    minShotTime: 1.2,
    passedThreshold: 22.0,
    minDist: 8.0,
    maxDist: 450.0,
  });
}

function handleMissileFlybyBandit(director, ctx, out) {
  if (!director.flybySet || director.flybyWorldPos.lengthSq() < 1) {
    director.flybyTarget = director.nearestAliveTargetToPoint(ctx.planePos, ctx.targets);
    director.flybyMissile = director.findActiveChasingMissile(director.flybyTarget, ctx.missiles);
  }
  const bandit = resolveFlybyBandit(director, ctx.planePos, ctx.targets);
  const banditPos = director.resolveTargetPosition(bandit);
  let chasingMissile = director.flybyMissile;
  if (!chasingMissile || !chasingMissile.alive) {
    chasingMissile = director.findActiveChasingMissile(bandit, ctx.missiles);
    director.flybyMissile = chasingMissile;
  }
  if (!bandit || !banditPos) {
    fallbackDogfightChase(ctx, out);
    return;
  }

  computeHorizBasis(director.resolveTargetForward(bandit), TMP_FWD_H, TMP_RIGHT_H);
  const banditSpeed = (bandit.velocity && bandit.velocity.lengthSq() > 1.0) ? bandit.velocity.length() : 180.0;
  const missilePos = chasingMissile?.position ?? null;
  ensureFlybyAnchor(director, {
    originPos: banditPos,
    fwdH: TMP_FWD_H,
    rightH: TMP_RIGHT_H,
    aheadDist: THREE.MathUtils.clamp(banditSpeed * 0.70, 75.0, 160.0),
    lateralDist: 24.0,
    lateralSign: resolveLateralSign(banditPos, missilePos ?? ctx.planePos, TMP_RIGHT_H),
    queryGroundHeight: ctx.queryGroundHeight,
    minAboveGround: 4.0,
    altOffset: -3.0,
    lockToGround: false,
  });

  stepFlybyPosition(director, ctx, out, 2.5, 0.20);
  const decoys = director.collectBanditDecoys(bandit, banditPos);
  TMP_LOOK_A.copy(banditPos);
  if (decoys.centroid) TMP_LOOK_A.lerp(decoys.centroid, 0.15);

  const currentDist = frameDualSubjectFlyby(director.camPos, TMP_LOOK_A, missilePos, {
    weightNearDist: 40.0,
    maxWeight: 0.22,
    minDualFov: 44.0,
    decoySpread: decoys.spread,
    noSecondaryLerpTarget: ctx.planePos,
  }, out);
  out.targetUp.copy(WORLD_UP);
  maybeTriggerFlybyExit(director, banditPos, TMP_FWD_H, currentDist, {
    minShotTime: 1.2,
    passedThreshold: 22.0,
    minDist: 8.0,
    maxDist: 450.0,
  });
}

function handleCockpitHero(director, ctx, out) {
  out.isRigidMount = true;
  out.targetFov = 58.0;
  const canopyY = (director.captainEyePos?.y ?? 0.85) + (director.fuselageRadiusY ? director.fuselageRadiusY * 0.65 : 1.35);
  const canopyZ = (director.captainEyePos?.z ?? -12.35) + 0.6;
  const sideOffset = (director.captainEyePos?.x ?? -0.39) * 0.6;

  out.targetCamPos.copy(ctx.planePos)
    .addScaledVector(ctx.right, sideOffset)
    .addScaledVector(ctx.up, canopyY)
    .addScaledVector(ctx.forward, -canopyZ);
  out.targetLook.copy(ctx.planePos)
    .addScaledVector(ctx.right, sideOffset * 0.3)
    .addScaledVector(ctx.up, canopyY - 0.35)
    .addScaledVector(ctx.forward, -canopyZ + 30.0);

  const shakeMag = (ctx.ias / 400.0) * 0.02;
  out.targetCamPos
    .addScaledVector(ctx.right, Math.sin(director.totalTimer * 48.0) * shakeMag)
    .addScaledVector(ctx.up, Math.cos(director.totalTimer * 62.0) * shakeMag);
  out.targetUp.copy(ctx.up);
}

export const CINEMATIC_SHOT_HANDLERS = Object.freeze({
  [CINEMATIC_SHOTS.TELEPHOTO_FLYBY]: handleTelephotoFlyby,
  [CINEMATIC_SHOTS.DYNAMIC_ORBIT_DOLLY]: handleDynamicOrbitDolly,
  [CINEMATIC_SHOTS.WINGTIP_ACTION]: handleWingtipAction,
  [CINEMATIC_SHOTS.HIGH_G_BANK_HERO]: handleHighGBankHero,
  [CINEMATIC_SHOTS.TERRAIN_CANYON_SKIM]: handleTerrainCanyonSkim,
  [CINEMATIC_SHOTS.TOUCHDOWN_SPOTTER]: handleTouchdownSpotter,
  [CINEMATIC_SHOTS.LEAD_IN_TRACKING]: handleLeadInTracking,
  [CINEMATIC_SHOTS.COCKPIT_HERO]: handleCockpitHero,
  [CINEMATIC_SHOTS.MISSILE_LAUNCH]: handleMissileLaunch,
  [CINEMATIC_SHOTS.MISSILE_TRACK]: handleMissileTrack,
  [CINEMATIC_SHOTS.BANDIT_POV]: handleBanditPov,
  [CINEMATIC_SHOTS.DOGFIGHT_PLAYER_TO_BANDIT]: handleDogfightPlayerToBandit,
  [CINEMATIC_SHOTS.DOGFIGHT_BANDIT_TO_PLAYER]: handleDogfightBanditToPlayer,
  [CINEMATIC_SHOTS.DOGFIGHT_FLYBY_PLAYER]: handleDogfightFlybyPlayer,
  [CINEMATIC_SHOTS.DOGFIGHT_FLYBY_BANDIT]: handleDogfightFlybyBandit,
  [CINEMATIC_SHOTS.MISSILE_FLYBY_BANDIT]: handleMissileFlybyBandit,
});
