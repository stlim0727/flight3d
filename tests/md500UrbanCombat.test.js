import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { MD500_CONFIG, MD500_WEAPONS } from '../src/config/md500Config.js';
import { MD500 } from '../src/aircraft/MD500.js';
import { buildGunSpec } from '../src/weapons/VulcanCannon.js';
import {
  RocketPodSystem,
  HYDRA70_SPEC,
  pointInsideBuilding,
  segmentHitsBuilding,
} from '../src/weapons/RocketPodSystem.js';
import { HelicopterCombatPilot } from '../src/pilot/HelicopterCombatPilot.js';
import {
  HeliUrbanCombatSim,
  buildUrbanCombatArena,
  hasUrbanLineOfSight,
} from '../src/combat/HeliUrbanCombatSim.js';
import { JamsilHeliCombatScenario } from '../src/director/scenarios/JamsilHeliCombatScenario.js';
import { JamsilHeliDemoScenario } from '../src/director/scenarios/JamsilHeliDemoScenario.js';
import { demoProfiles } from '../src/director/demoProfiles.js';
import { bundledDemoDefinition, canStartBundledDemo } from '../src/director/scenarios/bundledDemoDefinitions.js';

test('MD500_CONFIG defines standard twin M134 miniguns and twin M260 Hydra 70 rocket pods', () => {
  assert.ok(MD500_CONFIG.weapons, 'MD500_CONFIG.weapons should be defined');
  assert.equal(MD500_CONFIG.weapons.guns.length, 2);
  assert.equal(MD500_CONFIG.weapons.rockets.capacity, 14);
  assert.equal(MD500_CONFIG.weapons.rockets.pods, 2);
  assert.equal(MD500_CONFIG.weapons.rockets.tubesPerPod, 7);

  const gunSpec = buildGunSpec(MD500_WEAPONS.guns);
  assert.equal(gunSpec.capacity, 3000);
  assert.equal(gunSpec.roundsPerSecond, 100);
  assert.equal(gunSpec.muzzleOffsets.length, 2);
  assert.equal(gunSpec.muzzleOffsets[0][0], -1.05);
  assert.equal(gunSpec.muzzleOffsets[1][0], 1.05);
});

test('MD500 visual model attaches weapon plank, spins minigun barrels, and toggles on crash/reset', () => {
  const gltf = { scene: new THREE.Group() };
  const heli = new MD500({ gltf });

  assert.ok(heli.weaponsGroup, 'weaponsGroup should exist');
  assert.equal(heli.weaponsGroup.visible, true);
  assert.equal(heli.minigunBarrels.length, 2);
  assert.equal(heli.rocketPods.length, 2);

  const z0 = heli.minigunBarrels[0].rotation.z;
  heli.update(0.05, { minigunFiring: true });
  assert.notEqual(heli.minigunBarrels[0].rotation.z, z0);

  heli.setWeaponsArmed(false);
  assert.equal(heli.weaponsGroup.visible, false);
  heli.setWeaponsArmed(true);
  assert.equal(heli.weaponsGroup.visible, true);

  heli.triggerCrashVisuals();
  assert.equal(heli.weaponsGroup.visible, false);
  heli.resetCrashVisuals();
  assert.equal(heli.weaponsGroup.visible, true);
});

test('RocketPodSystem fires alternating M260 pods, accelerates on motor burn, and collides with buildings', () => {
  const pods = new RocketPodSystem(HYDRA70_SPEC);
  const shooter = {
    position: new THREE.Vector3(0, 40, 0),
    velocity: new THREE.Vector3(0, 0, -20),
    quaternion: new THREE.Quaternion(),
    ownerId: 'ALPHA-1',
    faction: 'friendly',
  };

  const r1 = pods.fire(shooter);
  assert.ok(r1);
  assert.equal(pods.remaining, 13);
  assert.ok(r1.position.x < 0, 'first rocket launches from left pod');

  // Cooldown blocks immediate double-fire
  assert.equal(pods.fire(shooter), null);
  pods.update(0.3, { terrainHeight: () => 0 });
  const r2 = pods.fire(shooter);
  assert.ok(r2);
  assert.equal(pods.remaining, 12);
  assert.ok(r2.position.x > 0, 'second rocket launches from right pod');

  // Verify motor burn accelerates forward speed (-Z)
  const initialSpeed = r2.velocity.length();
  pods.update(0.1, { terrainHeight: () => 0 });
  assert.ok(r2.velocity.length() > initialSpeed, 'rocket motor thrust should accelerate projectile');

  // Building impact event
  const wall = [{ x: 0, z: -80, width: 30, depth: 12, height: 100, baseY: 0 }];
  let impact = null;
  for (let i = 0; i < 60 && !impact; i++) {
    const events = pods.update(1 / 60, { buildings: wall, terrainHeight: () => 0 });
    impact = events.find((e) => e.type === 'rocketImpact' && e.reason === 'building') ?? null;
  }
  assert.ok(impact, 'rocket should detonate on skyscraper wall');

  pods.reload();
  assert.equal(pods.remaining, 14);
});

test('RocketPodSystem applies splash damage to hostile target and ignores same faction', () => {
  const pods = new RocketPodSystem(HYDRA70_SPEC);
  const shooter = {
    position: new THREE.Vector3(0, 50, 0),
    velocity: new THREE.Vector3(0, 0, 0),
    quaternion: new THREE.Quaternion(),
    ownerId: 'ALPHA-1',
    faction: 'friendly',
  };
  const targets = [
    { id: 'ALPHA-2', faction: 'friendly', alive: true, position: new THREE.Vector3(0, 50, -30) },
    { id: 'RED-1', faction: 'hostile', alive: true, position: new THREE.Vector3(0, 50, -40) },
  ];

  assert.ok(pods.fire(shooter));
  let hit = null;
  for (let i = 0; i < 80 && !hit; i++) {
    const events = pods.update(1 / 60, { targets, terrainHeight: () => 0 });
    hit = events.find((e) => e.type === 'rocketHit') ?? null;
  }
  assert.ok(hit, 'rocket should hit hostile target');
  assert.equal(hit.target.id, 'RED-1');
  assert.ok(hit.damage > 0.5);
});

test('Urban building line-of-sight and segment intersection helpers work accurately', () => {
  const tower = { x: 0, z: -50, width: 24, depth: 24, height: 100, baseY: 0 };
  assert.equal(pointInsideBuilding(0, 40, -50, tower), true);
  assert.equal(pointInsideBuilding(0, 120, -50, tower), false);
  assert.ok(segmentHitsBuilding({ x: 0, y: 40, z: 0 }, { x: 0, y: 40, z: -100 }, [tower]));
  assert.equal(hasUrbanLineOfSight([0, 40, 0], [0, 40, -100], [tower]), false);
  assert.equal(hasUrbanLineOfSight([40, 40, 0], [40, 40, -100], [tower]), true);
});

test('HelicopterCombatPilot prioritizes AMBUSH on blind-spot targets and FLANK on head-on threats', () => {
  const pilot = new HelicopterCombatPilot({ latencySec: 0 });
  const obs = {
    position: [0, 50, 0],
    velocity: [0, 0, -12],
    quaternion: [0, 0, 0, 1],
    angularVelocity: [0, 0, 0],
    agl: 50,
    onGround: false,
    torquePct: 50,
    visibleObstacles: [],
  };

  // Exposed head-on hostile (facing +Z, straight at us) triggers agile FLANK instead of jousting
  const headOn = [
    { id: 'RED-1', alive: true, position: [0, 50, -180], facingXZ: [0, 1] },
  ];
  const flankCmd = pilot.computeControls(obs, headOn, { gunRounds: 1500, rocketsRemaining: 14 }, 1 / 60);
  assert.equal(flankCmd.mode, 'FLANK');
  assert.ok(flankCmd.maneuver === 'STRAFE_L' || flankCmd.maneuver === 'STRAFE_R');
  assert.equal(flankCmd.targetId, 'RED-1');
  assert.equal(flankCmd.fireGun, true);

  // Two hostiles: RED-1 is slightly closer head-on, RED-2 has its back turned (facing -Z) -> AMBUSH RED-2!
  const mixed = [
    { id: 'RED-1', alive: true, position: [0, 50, -160], facingXZ: [0, 1] },
    { id: 'RED-2', alive: true, position: [12, 50, -190], facingXZ: [0, -1] },
  ];
  const ambushCmd = pilot.computeControls(obs, mixed, { gunRounds: 1500, rocketsRemaining: 14 }, 1 / 60);
  assert.equal(ambushCmd.mode, 'AMBUSH');
  assert.equal(ambushCmd.maneuver, 'DASH_IN');
  assert.equal(ambushCmd.targetId, 'RED-2');
  assert.equal(ambushCmd.fireGun, true);

  // Close-range surprise target (< 125 m) triggers BACK_PEDAL strafing while still firing
  const closeBlindSpot = [
    { id: 'RED-2', alive: true, position: [0, 50, -95], facingXZ: [0, -1] },
  ];
  const backPedalCmd = pilot.computeControls(obs, closeBlindSpot, { gunRounds: 1500, rocketsRemaining: 14 }, 1 / 60);
  assert.equal(backPedalCmd.mode, 'AMBUSH');
  assert.equal(backPedalCmd.maneuver, 'BACK_PEDAL');
  assert.equal(backPedalCmd.fireGun, true);

  // After short ambush rocket cooldown elapses, pilot authorizes a Hydra 70 shot
  let firedRocket = false;
  for (let i = 0; i < 90; i++) {
    const c = pilot.computeControls(obs, mixed, { gunRounds: 1500, rocketsRemaining: 14 }, 1 / 60);
    if (c.fireRocket) { firedRocket = true; break; }
  }
  assert.equal(firedRocket, true);
});

test('HeliUrbanCombatSim runs 2v2 MD500 urban dogfight cleanly between skyscrapers', () => {
  const arena = buildUrbanCombatArena(0, 0, 0);
  assert.ok(arena.length >= 8);

  const sim = new HeliUrbanCombatSim({ buildings: arena });
  sim.spawnDefaultSquadrons(0, 0, 0);
  assert.equal(sim.units.length, 4);
  assert.equal(sim.getAliveByFaction('friendly').length, 2);
  assert.equal(sim.getAliveByFaction('hostile').length, 2);

  let shotsFired = false;
  for (let i = 0; i < 360; i++) {
    sim.step(1 / 60);
    for (const u of sim.units) {
      assert.ok(Number.isFinite(u.position.x) && Number.isFinite(u.position.y) && Number.isFinite(u.position.z));
      if (u.cannon.rounds < u.cannon.capacity || u.rockets.remaining < u.rockets.capacity) {
        shotsFired = true;
      }
    }
  }
  assert.equal(shotsFired, true, 'MD500 combat AI should engage and expend ammunition during urban dogfight');
});

test('JamsilHeliCombatScenario is registered as an MD500 demo profile and updates cleanly', () => {
  const profiles = demoProfiles('MD500', 'incheon');
  assert.ok(profiles.some((p) => p.id === 'jamsil-urban-combat'));
  assert.equal(canStartBundledDemo('MD500', 'incheon', 'jamsil-urban-combat'), true);
  const def = bundledDemoDefinition('MD500', 'incheon', 'jamsil-urban-combat');
  assert.equal(def?.Scenario, JamsilHeliCombatScenario);

  const scenario = new JamsilHeliCombatScenario();
  scenario.start(0, 0, 0);
  assert.equal(scenario.stage, 'ENGAGE');
  const ctrl = scenario.update(1 / 60);
  assert.ok(ctrl);
  assert.ok(Number.isFinite(ctrl.collective));
  scenario.stop();
  assert.equal(scenario.stage, 'IDLE');
});

test('HeliUrbanCombatSim reanchors elevation for streamed DEM and promotes surviving lead on kill', () => {
  const sim = new HeliUrbanCombatSim({ origin: { x: 0, z: 0, groundY: 0 } });
  sim.spawnDefaultSquadrons(0, 0, 0);

  const yBefore = sim.getLeadUnit().position.y;
  const delta = sim.reanchorGroundElevation(22.5);
  assert.equal(delta, 22.5);
  assert.equal(sim.origin.groundY, 22.5);
  assert.ok(Math.abs(sim.getLeadUnit().position.y - (yBefore + 22.5)) < 1e-6);

  const originalLead = sim.getLeadUnit();
  assert.equal(originalLead.id, 'ALPHA-1');
  originalLead.alive = false;
  const promoted = sim.getLeadUnit();
  assert.equal(promoted.alive, true);
  assert.equal(promoted.id, 'ALPHA-2');
  assert.equal(promoted.isLead, true);
  assert.equal(originalLead.isLead, false);
});

test('Destroyed MD500 falls under gravity, tumbles, and triggers wreckImpact on ground', () => {
  const sim = new HeliUrbanCombatSim({ origin: { x: 0, z: 0, groundY: 0 } });
  sim.spawnDefaultSquadrons(0, 0, 0);
  const victim = sim.units.find((u) => u.id === 'RED-1');
  const startY = victim.position.y;
  assert.ok(startY > 30);

  sim._applyDamage(sim.units[0], victim, 1.0, 'minigun', victim.position.clone());
  assert.equal(victim.alive, false);
  assert.equal(victim.physics.engineOn, false);
  assert.equal(victim.physics.rotorOmega, 0);

  let impacted = false;
  for (let i = 0; i < 400; i++) {
    const events = sim.step(1 / 60);
    if (events.some((e) => e.type === 'wreckImpact' && e.targetId === 'RED-1')) {
      impacted = true;
      break;
    }
  }
  assert.ok(victim.position.y < startY - 15, 'destroyed MD500 must fall instead of freezing mid-air');
  assert.equal(impacted, true, 'destroyed MD500 must emit wreckImpact on hitting ground');
});

test('JamsilHeliCombatScenario transitions director to COMPLETED and stops when combat finishes', () => {
  const transitions = [];
  let stopped = false;
  const director = {
    sim: null,
    updateBanner() {},
    setStage(stage) { transitions.push(stage); },
    stop() {
      stopped = true;
      scenario.stop();
    },
  };
  const scenario = new JamsilHeliCombatScenario(director);
  scenario.start(0, 0, 0);
  for (const unit of scenario.combatSim.units) {
    if (unit.faction === 'hostile') unit.alive = false;
  }
  scenario.combatSim.alphaKills = 2;

  const ctrl = scenario.update(1 / 60);
  assert.equal(ctrl, null);
  assert.deepEqual(transitions, [JamsilHeliCombatScenario.STAGES.COMPLETED]);
  assert.equal(stopped, true);
  assert.equal(scenario.completed, true);
  assert.equal(scenario.result.status, 'completed');
  assert.equal(scenario.result.alphaKills, 2);
});

test('JamsilHeliDemoScenario initializes helicopterPhysics on elevated terrain and completes via director', () => {
  const transitions = [];
  let stopped = false;
  const sim = {
    position: new THREE.Vector3(0, 0, 0),
    linearVelocity: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    angularVelocity: new THREE.Vector3(),
    controls: {},
    telemetry: { onGround: false, agl: 0, radioAltFt: 0 },
    currentTerrain: { getHeight: () => 12 },
  };
  const director = {
    sim,
    updateBanner() {},
    setStage(stage) { transitions.push(stage); },
    stop() {
      stopped = true;
      scenario.stop();
    },
  };
  const scenario = new JamsilHeliDemoScenario(director);
  scenario.start();
  assert.ok(sim.helicopterPhysics, 'start() must initialize sim.helicopterPhysics when absent');
  assert.ok(sim.position.y > 13, `expected elevated pad spawn above 12 m terrain, got ${sim.position.y}`);
  assert.equal(sim._prevHeliGroundY, 12);

  // Jump straight to the final touchdown waypoint on the ground and verify director completion.
  scenario.index = scenario.waypoints.length - 1;
  scenario.stage = scenario.waypoints[scenario.index].stage;
  sim.helicopterPhysics.onGround = true;
  sim.helicopterPhysics.position = [0, sim.position.y, 0];
  const ctrl = scenario.update(1 / 60);
  assert.equal(ctrl, null);
  assert.deepEqual(transitions, [JamsilHeliDemoScenario.STAGES.COMPLETED]);
  assert.equal(stopped, true);
  assert.equal(scenario.completed, true);
  assert.equal(scenario.result.status, 'completed');
});
