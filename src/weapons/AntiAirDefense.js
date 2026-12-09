import * as THREE from 'three';
import { applyLocalizedHit } from '../physics/localizedCombatDamage.js';
import { addDamage, applyZoneDamage, combatDamageState } from '../physics/combatDamage.js';
import {
  aimQuaternion, AntiAirOperator, headingPitchOf,
} from './AntiAirOperator.js';
import { buildGunSpec, VulcanCannon } from './VulcanCannon.js';

export const AA_TRACER_FADE_SEC = 0.18;

const DEFAULTS = Object.freeze({
  rangeM: 3000,
  burstIntervalSec: 0.6,
  roundsPerBurst: 3,
  barrels: 1,
  damagePerHit: 0.045,
  minimumAltitudeM: 20,
  maximumAltitudeM: 4000,
  muzzleVelocityMps: 900,
  roundsPerSecond: 8,
  projectileMassKg: 0.9,
  projectileDiameterM: 0.04,
  dragCoefficient: 0.02,
  gravityScale: 1,
  lifeSeconds: 8,
  hitRadiusM: 12,
  targetRadiusM: 8,
  reactionSec: 0.35,
  slewDegPerSec: 70,
  aimErrorDeg: 0.15,
  acceptanceDeg: 1.5,
});

function pick(gun, mount, config, key, fallback) {
  const value = gun[key] ?? mount[key] ?? config[key];
  return Number.isFinite(value) ? value : fallback;
}

function mix(seed, value) {
  let bits = Math.imul((seed ^ value) || 1, 0x45d9f3b);
  bits = Math.imul(bits ^ (bits >>> 16), 0x45d9f3b);
  return ((bits ^ (bits >>> 16)) >>> 0) / 0x100000000;
}

function mixHash(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return hash >>> 0;
}

export function configureAntiAirBatteries(vessels) {
  for (const vessel of vessels ?? []) {
    const config = vessel.descriptor?.antiAir;
    vessel.antiAir = !config ? [] : (Array.isArray(config.mounts) ? config.mounts : [config]).map((mount, index) => {
      const gun = mount.gun ?? config.gun ?? {};
      const spec = {};
      for (const [key, fallback] of Object.entries(DEFAULTS)) spec[key] = pick(gun, mount, config, key, fallback);
      const barrels = Math.max(1, Math.min(4, Math.round(spec.barrels)));
      const barrelSpacingM = barrels >= 4 ? 0.7 : 0.5;
      const barrelOffsets = Array.from({ length: barrels }, (_, index) => barrels === 1
        ? [0, 0, 0]
        : [(index - (barrels - 1) / 2) * barrelSpacingM, 0, 0]);
      const gunSpec = buildGunSpec(barrelOffsets.map(muzzleOffset => ({
        capacity: 1_000_000,
        roundsPerSecond: spec.roundsPerSecond / barrels,
        muzzleVelocityMps: spec.muzzleVelocityMps,
        gravityScale: spec.gravityScale,
        projectileMassKg: spec.projectileMassKg,
        projectileDiameterM: spec.projectileDiameterM,
        dragCoefficient: spec.dragCoefficient,
        lifeSeconds: spec.lifeSeconds,
        hitRadiusM: spec.hitRadiusM,
        targetRadiusM: spec.targetRadiusM,
        damageRangeM: spec.hitRadiusM,
        damagePerHit: spec.damagePerHit,
        gunRangeM: spec.rangeM,
        muzzleOffset,
      })));
      const seed = pick(gun, mount, config, 'seed', 0);
      return {
        id: `${vessel.id}-aa-${index + 1}`,
        faction: mount.faction ?? config.faction ?? vessel.faction,
        mount: { x: mount.x ?? mount.offset?.[0] ?? 0, y: mount.y ?? mount.offset?.[1] ?? 0, z: mount.z ?? mount.offset?.[2] ?? 0 },
        barrels,
        ...spec,
        gunSpec,
        gun: new VulcanCannon(gunSpec),
        operator: new AntiAirOperator({
          reactionSec: spec.reactionSec,
          slewDegPerSec: spec.slewDegPerSec,
          aimErrorDeg: spec.aimErrorDeg,
          acceptanceDeg: spec.acceptanceDeg,
          seed: Number.isSafeInteger(seed) ? seed : 0,
        }),
        aim: { ...headingPitchOf(new THREE.Vector3(0, 0, -1)), rangeM: 0, targetId: null },
        nextBurstSec: 0,
        burstEndSec: -Infinity,
        burstIndex: 0,
        roundsFired: 0,
        lastBurst: null,
        bursts: [],
      };
    });
  }
}

function mountWorldPosition(battery, vessel) {
  const rad = vessel.headingDeg * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const { x, y, z } = battery.mount;
  return new THREE.Vector3(
    vessel.position.x + x * cos - z * sin,
    vessel.position.y + y,
    vessel.position.z + x * sin + z * cos,
  );
}

function targetFaction(target) {
  return target.faction ?? (target.hostile === false ? 'friendly' : 'hostile');
}

function targetId(target) {
  return String(target.id ?? target.callsign ?? '');
}

function eligibleTarget(battery, target, muzzle) {
  if (!target?.alive || target.damage >= 0.8 || targetFaction(target) === battery.faction) return false;
  const altitude = target.position.y - muzzle.y;
  return altitude >= battery.minimumAltitudeM && altitude <= battery.maximumAltitudeM
    && muzzle.distanceTo(target.position) <= battery.rangeM;
}

function proximityScore(target, muzzle, shipVelocity) {
  const relativePosition = new THREE.Vector3(
    target.position.x - muzzle.x,
    target.position.y - muzzle.y,
    target.position.z - muzzle.z,
  );
  const distance = relativePosition.length();
  const relativeVelocity = new THREE.Vector3(
    (target.velocity?.x ?? 0) - shipVelocity.x,
    (target.velocity?.y ?? 0) - shipVelocity.y,
    (target.velocity?.z ?? 0) - shipVelocity.z,
  );
  const speedSq = relativeVelocity.lengthSq();
  if (speedSq < 1e-6) return distance;
  const closingSpeed = -relativePosition.dot(relativeVelocity) / distance;
  const timeToClosest = Math.min(20, Math.max(0, -relativePosition.dot(relativeVelocity) / speedSq));
  const closestApproach = relativePosition.addScaledVector(relativeVelocity, timeToClosest).length();
  return closestApproach + timeToClosest * 8
    - Math.max(0, closingSpeed) * 2
    + Math.max(0, -closingSpeed) * 4;
}

function selectTarget(battery, targets, muzzle, shipVelocity, commitments) {
  let target = null;
  let best = Infinity;
  for (const candidate of targets) {
    if (!eligibleTarget(battery, candidate, muzzle)) continue;
    if (muzzle.distanceTo(candidate.position) < 1) continue;
    const id = targetId(candidate);
    const score = proximityScore(candidate, muzzle, shipVelocity)
      + (commitments.get(id) ?? 0) * 260
      - (id === battery.operator.targetId ? 80 : 0);
    if (score < best) {
      best = score;
      target = candidate;
    }
  }
  return target;
}

export function shrapnelHitZone(roll) {
  if (roll < 0.5) return 'fuselage';
  if (roll < 0.65) return 'wingL';
  if (roll < 0.8) return 'wingR';
  return 'tail';
}

function applyFallbackHit(battery, target, amount, events, seed, shotIndex) {
  const hitZone = shrapnelHitZone(mix(seed ^ 0x4bb581ef, shotIndex));
  const localized = target.localizedDamage;
  const result = localized
    ? applyLocalizedHit(localized, hitZone, amount, mix(seed ^ 0x42fb91a2, shotIndex), { source: 'antiAir' })
    : { damage: amount, fatal: false };
  if (!localized && target.damageZones) applyZoneDamage(target.damageZones, hitZone, result.damage * 1.35);
  target.lastHitZone = hitZone;
  target.damage = result.fatal ? 1 : addDamage(target.damage, result.damage);
  target.damageState = combatDamageState(target.damage);
  if (target.damage < 1) {
    events.push({
      type: 'damage', target, source: 'antiAir', amount: result.damage, damage: target.damage,
      hitZone, damageZones: target.damageZones ? { ...target.damageZones } : null,
      position: target.position.clone(),
    });
    return;
  }
  target.alive = false;
  target.respawnTimer = 20;
  events.push({
    type: 'detonation', missile: null, target, surface: false,
    position: target.position.clone(), velocity: target.velocity.clone(),
  });
  events.push({
    type: 'kill', target, missile: null, source: 'antiAir', amount: result.damage, hitZone,
    damageZones: target.damageZones ? { ...target.damageZones } : null,
    position: target.position.clone(), velocity: target.velocity.clone(),
  });
}

export function stepAntiAirDefense(vessels, targets, {
  elapsed, dt = 1 / 120, seed = 0, events, applyHit = null,
}) {
  for (const vessel of vessels ?? []) {
    const commitments = new Map();
    for (const battery of vessel.antiAir ?? []) {
      battery.bursts = battery.bursts.filter(burst => elapsed < burst.arrivalSec + AA_TRACER_FADE_SEC);
      const muzzle = mountWorldPosition(battery, vessel);
      const shipVelocity = new THREE.Vector3(
        vessel.velocity?.x ?? 0, vessel.velocity?.y ?? 0, vessel.velocity?.z ?? 0,
      );
      const target = selectTarget(battery, targets, muzzle, shipVelocity, commitments);
      if (target) {
        const id = targetId(target);
        commitments.set(id, (commitments.get(id) ?? 0) + 1);
      }
      if (!target) battery.operator.release();
      const track = target
        ? battery.operator.track(muzzle, target, shipVelocity, elapsed, dt, battery.gunSpec)
        : null;
      battery.aim = {
        ...headingPitchOf(battery.operator.forward),
        rangeM: track?.aim?.rangeM ?? 0,
        timeOfFlightSec: track?.aim?.timeOfFlight ?? 0,
        targetId: track?.id ?? null,
      };
      if (target && track?.aim
        && battery.operator.ready(elapsed, battery.nextBurstSec, track.aim.rangeM, battery.rangeM)) {
        battery.nextBurstSec = elapsed + battery.burstIntervalSec;
        battery.burstEndSec = elapsed + battery.roundsPerBurst / battery.gunSpec.roundsPerSecond;
        battery.shotIndex = battery.burstIndex++;
        battery.lastBurst = { timeSec: elapsed, target: String(target.callsign ?? target.id ?? '') };
        battery.bursts.push({
          from: muzzle.clone(), to: track.aim.point.clone(),
          launchedSec: elapsed, arrivalSec: elapsed + track.aim.timeOfFlight,
        });
        events.push({
          type: 'aaBurst', source: battery.id, target, position: muzzle.clone(),
          rounds: battery.roundsPerBurst, timeSec: elapsed, aimPoint: track.aim.point.clone(),
          heavy: (battery.gunSpec?.projectileDiameterM ?? 0) >= 0.08,
        });
      }
      battery.gun.setTrigger(Boolean(target && track?.aim) && elapsed < battery.burstEndSec);
      const opponents = targets.filter(candidate => targetFaction(candidate) !== battery.faction);
      const roundsBefore = battery.gun.rounds;
      const hits = battery.gun.update(dt, {
        active: true, position: muzzle, velocity: shipVelocity,
        quaternion: aimQuaternion(battery.operator.forward), onGround: false,
      }, opponents, { includeFriendly: true });
      battery.roundsFired += roundsBefore - battery.gun.rounds;
      if (battery.gun.rounds < battery.roundsPerBurst * 2) battery.gun.reload();
      const baseSeed = (Number.isSafeInteger(seed) ? seed : 0) ^ mixHash(battery.id);
      for (const hit of hits) {
        if (hit.type !== 'bulletHit') continue;
        if (applyHit) {
          applyHit(hit, battery);
        } else {
          applyFallbackHit(battery, hit.target, hit.damage / (hit.integrity || 1), events,
            baseSeed, battery.shotIndex * 1024 + battery.burstIndex);
        }
        events.push({
          type: 'aaHit', source: battery.id, target: hit.target, amount: hit.damage,
          hitZone: hit.target.lastHitZone ?? null, position: hit.position.clone(), timeSec: elapsed,
        });
      }
    }
  }
}
