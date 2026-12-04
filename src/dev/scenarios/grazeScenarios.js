import * as THREE from 'three';
import { buildingProbeContact } from '../../physics/CollisionDetector.js';

/**
 * Survivable versus direct obstacle contact (#1297), on the obstacles the
 * collision detector actually holds. CollisionDetector and the contact model
 * decide the outcome; these only place the aircraft.
 */
const SPEED = 50;

function clearOfBuildings(sim, points, margin, ignore) {
  const data = sim.collisionDetector?.foliage?.buildingData ?? [];
  return points.every(p => data.every(b => b === ignore
    || buildingProbeContact(p, margin, b).penetration <= 0));
}

function place(sim, position, headingRad, yawInRad = 0) {
  const yaw = headingRad - yawInRad;
  sim.position.copy(position);
  sim.quaternion.setFromEuler(new THREE.Euler(0.02, yaw, 0, 'YXZ'));
  sim.linearVelocity.set(-Math.sin(yaw), 0, -Math.cos(yaw)).multiplyScalar(SPEED);
  sim.angularVelocity.set(0, 0, 0);
  sim.lastOnGround = false;
  sim.airborneTime = 15;
  sim.gear?.setGearTarget?.(false);
}

/** A tall Neon tower with open air along one façade, in its local frame. */
function findTower(sim) {
  const towers = (sim.collisionDetector?.foliage?.buildingData ?? [])
    .filter(b => b.height > 80 && Math.min(b.localWidth ?? b.width, b.localDepth ?? b.depth) > 25)
    .sort((a, b) => a.x - b.x || a.z - b.z);
  for (const b of towers) {
    const rot = b.localWidth !== undefined ? (b.rotationY || 0) : 0;
    const hx = (b.localWidth ?? b.width) * 0.5;
    const hz = (b.localDepth ?? b.depth) * 0.5;
    const y = b.y + THREE.MathUtils.clamp(b.height * 0.5, 30, 70);
    const world = (lx, lz) => new THREE.Vector3(b.x + Math.cos(rot) * lx + Math.sin(rot) * lz, y, b.z - Math.sin(rot) * lx + Math.cos(rot) * lz);
    // The aircraft flies along the -X façade toward local -Z, the tower on its right.
    const path = [];
    for (let lz = hz + 40; lz >= -hz - 80; lz -= 8) path.push(world(-hx - 6, lz));
    if (clearOfBuildings(sim, path, 9, b)) return { b, rot, hx, hz, y, world };
  }
  return null;
}

/** A tall tree on level ground with no other crown near the flight line. */
function findTree(sim, lateral) {
  const detector = sim.collisionDetector;
  const trees = detector?.foliage?.treeData ?? [];
  const ground = (x, z) => detector?.getTerrainHeight?.(x, z) ?? sim.currentTerrain?.getHeight?.(x, z) ?? 0;
  return trees.find(tree => {
    if (tree.height < 10) return false;
    const y = tree.y + tree.height * 0.6;
    const z = tree.z - lateral(tree);
    for (let x = tree.x - 60; x <= tree.x + 80; x += 10) if (y - ground(x, z) < 6) return false;
    return !trees.some(other => other !== tree && Math.abs(other.z - z) < other.radius + 7
      && other.x > tree.x - 70 && other.x < tree.x + 90);
  });
}

export function setupGraze(sim, kind) {
  sim.controls.throttle = 0;
  sim.autopilot.disengage();
  if (kind === 'tower-graze' || kind === 'tower-direct') {
    const site = findTower(sim);
    if (!site) throw new Error('No tower fixture');
    // Right wingtip (5.5 m out, 0.5 m probe) 0.3 m off the façade, closing at 1.5°.
    if (kind === 'tower-graze') place(sim, site.world(-site.hx - 6.3, site.hz - 4), site.rot, THREE.MathUtils.degToRad(1.5));
    else place(sim, site.world(-site.hx - 30, 0), site.rot, THREE.MathUtils.degToRad(60));
    return;
  }
  // Wing probes: 5.5 m out, 0.5 m radius. The right wingtip clips 0.6 m of crown
  // edge, or runs into the trunk. Heading +X puts the right wing on +Z.
  const edge = kind === 'tree-graze';
  const lateral = tree => (edge ? tree.radius + 0.5 - 0.6 : 0) + 5.5;
  const tree = findTree(sim, lateral);
  if (!tree) throw new Error('No tree fixture');
  place(sim, new THREE.Vector3(tree.x - 40, tree.y + tree.height * 0.6, tree.z - lateral(tree)), -Math.PI / 2);
}

const wingDamage = sim => Math.max(sim.gear.bodyDamage.wingL ?? 0, sim.gear.bodyDamage.wingR ?? 0);

/**
 * The pilot of the graze fixtures: holds the wings level and a shallow climb,
 * and after the first obstacle contact banks 15° away from it (the obstacle
 * is on the right in these fixtures) for 1.5 s, then levels the wings again.
 * Positive aileron rolls right; positive elevator pitches up. `memory` keeps
 * when the contact happened, in the fixture's physics clock.
 */
export function recoveryPilot(sim, memory) {
  const now = sim.obstacleContactClock ?? 0;
  if (memory.contactAt == null && sim.telemetry?.obstacleContact) memory.contactAt = now;
  const sinceContact = memory.contactAt == null ? Infinity : now - memory.contactAt;
  const targetRoll = sinceContact < 1.5 ? -15 : 0;
  const roll = sim.telemetry?.rollDeg ?? 0;
  const pitch = sim.telemetry?.pitchDeg ?? 0;
  const rollRate = -sim.angularVelocity.z;
  const pitchRate = sim.angularVelocity.x;
  const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));
  sim.controls.throttle = 0.75;
  sim.controls.setVirtualInput('aileron', clamp(0.05 * (targetRoll - roll) - 0.5 * rollRate, 1));
  sim.controls.setVirtualInput('elevator', clamp(0.06 * (3 - pitch) - 0.4 * pitchRate, 0.6));
  sim.controls.setVirtualInput('rudder', 0);
}

export const GRAZE_SCENARIOS = {
  'tower-graze': {
    airports: ['neon'], aircraft: ['C172'], kind: 'physical', duration: 6,
    labelKey: 'dev.scenario.tower-graze', descriptionKey: 'dev.expect.graze',
    setup: sim => setupGraze(sim, 'tower-graze'),
    control: recoveryPilot,
    observe(sim, o) {
      o.grazed ||= sim.telemetry.obstacleContact?.type === 'BUILDING';
      o.wingDamage = wingDamage(sim);
      o.dents = sim.obstacleContact?.dents.length ?? 0;
    },
    verdict: o => !o.crashed && o.grazed && o.wingDamage > 0 && o.wingDamage < 1 && o.speed > 25,
  },
  'tower-direct': {
    airports: ['neon'], aircraft: ['C172'], kind: 'physical', expectedCrash: 'BUILDING', duration: 3,
    labelKey: 'dev.scenario.tower-direct', descriptionKey: 'dev.expect.collision',
    setup: sim => setupGraze(sim, 'tower-direct'),
  },
  'tree-graze': {
    airports: ['coastal'], aircraft: ['C172'], kind: 'physical', duration: 6,
    labelKey: 'dev.scenario.tree-graze', descriptionKey: 'dev.expect.graze',
    setup: sim => setupGraze(sim, 'tree-graze'),
    control: recoveryPilot,
    observe(sim, o) {
      o.grazed ||= sim.telemetry.obstacleContact?.type === 'TREE';
      o.wingDamage = wingDamage(sim);
      o.dents = sim.obstacleContact?.dents.length ?? 0;
    },
    verdict: o => !o.crashed && o.grazed && o.wingDamage > 0 && o.wingDamage < 1 && o.speed > 25,
  },
  'tree-trunk': {
    airports: ['coastal'], aircraft: ['C172'], kind: 'physical', expectedCrash: 'TREE', duration: 3,
    labelKey: 'dev.scenario.tree-trunk', descriptionKey: 'dev.expect.collision',
    setup: sim => setupGraze(sim, 'tree-trunk'),
  },
};
