import { applyLocalizedHit } from '../physics/localizedCombatDamage.js';
import * as THREE from 'three';
import {
  addDamage,
  applyZoneDamage,
  combatDamageState,
} from '../physics/combatDamage.js';

// Simulation pacing for the game presentation.
const TRACER_SPEED = 1800;
const ACQUIRE_SEC = 0.2;
const BURST_AREA_FRACTION = 0.12;
export const AA_TRACER_FADE_SEC = 0.18;

const DEFAULTS = Object.freeze({
  rangeM: 3000,
  burstIntervalSec: 0.6,
  roundsPerBurst: 3,
  hitChance: 0.12,
  damagePerHit: 0.045,
  minimumAltitudeM: 20,
  maximumAltitudeM: 4000,
});

function mix(seed, value) {
  let bits = Math.imul((seed ^ value) || 1, 0x45d9f3b);
  bits = Math.imul(bits ^ (bits >>> 16), 0x45d9f3b);
  return ((bits ^ (bits >>> 16)) >>> 0) / 0x100000000;
}

export function configureAntiAirBatteries(vessels) {
  for (const vessel of vessels ?? []) {
    const config = vessel.descriptor?.antiAir;
    vessel.antiAir = !config ? [] : (Array.isArray(config.mounts) ? config.mounts : [config]).map((mount, index) => {
      const spec = { ...DEFAULTS, ...config, ...mount };
      return {
        id: `${vessel.id}-aa-${index + 1}`,
        faction: mount.faction ?? config.faction ?? vessel.faction,
        mount: { x: mount.x ?? mount.offset?.[0] ?? 0, y: mount.y ?? mount.offset?.[1] ?? 0, z: mount.z ?? mount.offset?.[2] ?? 0 },
        rangeM: spec.rangeM,
        burstIntervalSec: spec.burstIntervalSec,
        roundsPerBurst: spec.roundsPerBurst,
        hitChance: spec.hitChance,
        damagePerHit: spec.damagePerHit,
        minimumAltitudeM: spec.minimumAltitudeM,
        maximumAltitudeM: spec.maximumAltitudeM,
        seed: spec.seed,
        nextBurstSec: 0,
        burstIndex: 0,
        roundsFired: 0,
        lastBurst: null,
        trackedTarget: null,
        acquiredSec: 0,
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

export function shrapnelHitZone(roll) {
  if (roll < 0.5) return 'fuselage';
  if (roll < 0.65) return 'wingL';
  if (roll < 0.8) return 'wingR';
  return 'tail';
}

export function stepAntiAirDefense(vessels, targets, { elapsed, seed = 0, events }) {
  for (const vessel of vessels ?? []) {
    for (const battery of vessel.antiAir ?? []) {
      for (const burst of battery.bursts) {
        if (!burst.resolved && elapsed >= burst.arrivalSec) {
          burst.resolved = true;
          if (burst.target.alive && targets.includes(burst.target)) {
            resolveBurst(battery, burst, elapsed, events);
          }
        }
      }
      battery.bursts = battery.bursts.filter(burst => elapsed < burst.arrivalSec + AA_TRACER_FADE_SEC);

      const muzzle = mountWorldPosition(battery, vessel);
      const target = selectTarget(battery, targets, muzzle);
      if (target !== battery.trackedTarget) {
        battery.trackedTarget = target;
        battery.acquiredSec = elapsed + ACQUIRE_SEC;
      }
      if (!target || elapsed + 1e-9 < Math.max(battery.acquiredSec, battery.nextBurstSec)) continue;

      battery.nextBurstSec = elapsed + battery.burstIntervalSec;
      const index = battery.burstIndex++;
      const distance = muzzle.distanceTo(target.position);
      battery.roundsFired += battery.roundsPerBurst;
      battery.lastBurst = { timeSec: elapsed, target: String(target.callsign ?? target.id ?? '') };
      battery.bursts.push({
        index, seed, target, from: muzzle, to: target.position.clone(),
        launchedSec: elapsed, arrivalSec: elapsed + distance / TRACER_SPEED,
        areaRadius: distance * BURST_AREA_FRACTION,
        resolved: false,
      });
      events.push({
        type: 'aaBurst', source: battery.id, target, position: muzzle.clone(),
        rounds: battery.roundsPerBurst, timeSec: elapsed,
      });
    }
  }
}

function selectTarget(battery, targets, muzzle) {
  let nearest = null;
  let nearestDistance = battery.rangeM;
  for (const target of targets) {
    if (!target.alive || target.damage >= 0.8) continue;
    if ((target.faction ?? (target.hostile ? 'hostile' : 'friendly')) === battery.faction) continue;
    const altitude = target.position.y - muzzle.y;
    if (altitude < battery.minimumAltitudeM || altitude > battery.maximumAltitudeM) continue;
    const distance = target.position.distanceTo(muzzle);
    if (distance < 0.05 || distance > battery.rangeM) continue;
    if (target === battery.trackedTarget) return target;
    if (distance < nearestDistance || !nearest) {
      nearest = target;
      nearestDistance = distance;
    }
  }
  return nearest;
}

function resolveBurst(battery, { index: burst, seed, target, to, areaRadius }, elapsed, events) {
  let fatal = false;
  let hitZone = null;
  let amount = 0;
  const baseSeed = (Number.isSafeInteger(seed) ? seed : 0) ^ mixHash(battery.id);
  const insideBurst = target.position.distanceToSquared(to) <= areaRadius * areaRadius;
  for (let round = 0; round < battery.roundsPerBurst; round++) {
    const value = mix(baseSeed, burst * 1024 + round);
    if (!insideBurst || value >= battery.hitChance) {
      events.push({ type: 'aaMiss', source: battery.id, target, timeSec: elapsed });
      continue;
    }
    const shotIndex = burst * 1024 + round;
    hitZone = shrapnelHitZone(mix(baseSeed ^ 0x4bb581ef, shotIndex));
    const localized = target.localizedDamage;
    const result = localized
      ? applyLocalizedHit(localized, hitZone, battery.damagePerHit, mix(baseSeed ^ 0x42fb91a2, shotIndex), { source: 'antiAir' })
      : { damage: battery.damagePerHit, fatal: false };
    if (!localized && target.damageZones) applyZoneDamage(target.damageZones, hitZone, result.damage * 1.35);
    fatal ||= result.fatal;
    amount += result.damage;
    events.push({
      type: 'aaHit', source: battery.id, target, amount: result.damage, hitZone,
      position: target.position.clone(), timeSec: elapsed,
    });
  }
  if (!target.alive || amount <= 0) return;

  target.lastHitZone = hitZone;
  target.damage = fatal ? 1 : addDamage(target.damage, amount);
  target.damageState = combatDamageState(target.damage);
  if (target.damage < 1) {
    events.push({
      type: 'damage', target, source: 'antiAir', amount, damage: target.damage, hitZone,
      damageZones: target.damageZones ? { ...target.damageZones } : null,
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
    type: 'kill', target, missile: null, source: 'antiAir', amount, hitZone,
    damageZones: target.damageZones ? { ...target.damageZones } : null,
    position: target.position.clone(), velocity: target.velocity.clone(),
  });
}

function mixHash(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}
