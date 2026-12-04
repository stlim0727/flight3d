import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createHeadlessSimulation } from '../src/core/HeadlessSimulation.js';
import {
  bodyContactKnockSeverity, bodyScrapeState, crashImpactCue, impactSeverity,
  structuralSnapSeverity, waterImpactSeverity,
} from '../src/audio/impactSoundState.js';

describe('Impact sound cues from contact data', () => {
  it('maps crash surfaces and scales severity with the effect impact speed', () => {
    const fast = new THREE.Vector3(0, -10, -70);
    assert.equal(crashImpactCue({ type: 'WATER' }, fast).surface, 'water');
    assert.equal(crashImpactCue({ type: 'TREE' }, fast).surface, 'tree');
    for (const type of ['BUILDING', 'TOWER', 'SHIP', 'AIRCRAFT']) assert.equal(crashImpactCue({ type }, fast).surface, 'structure');
    assert.equal(crashImpactCue({ type: 'TERRAIN' }, fast).surface, 'ground');
    assert.ok(crashImpactCue({ type: 'TERRAIN' }, new THREE.Vector3(0, 0, -20)).severity
      < crashImpactCue({ type: 'TERRAIN' }, fast).severity);
    // The reported speed counts when the velocity was already damped, as in the visuals.
    assert.equal(crashImpactCue({ type: 'TREE', speedKnots: 130 }, null).severity, impactSeverity(130 / 1.94384));
    assert.equal(impactSeverity(1e6), 2);
    assert.equal(impactSeverity(NaN), 0.15);
  });

  it('slaps the water harder for a steep sink than a skim at the same speed', () => {
    assert.ok(waterImpactSeverity({ x: 0, y: -6, z: -25 }) > waterImpactSeverity({ x: 0, y: -0.5, z: -25 }));
  });

  it('scrapes only while a body patch slides, louder when pressed harder, duller on soil', () => {
    const out = {};
    assert.equal(bodyScrapeState([], 0, out).level, 0);
    assert.equal(bodyScrapeState(undefined).level, 0);
    assert.equal(bodyScrapeState([{ speed: 0.1, load: 9000 }]).level, 0, 'resting contact is silent');
    const graze = bodyScrapeState([{ speed: 28, load: 1700 }]).level;
    const belly = bodyScrapeState([{ speed: 28, load: 7800 }, { speed: 28, load: 900 }]).level;
    assert.ok(graze > 0 && belly > graze);
    assert.ok(bodyScrapeState([{ speed: 5, load: 8000 }]).level < bodyScrapeState([{ speed: 20, load: 8000 }]).level);
    assert.equal(bodyScrapeState([{ speed: 20, load: 8000 }], 0.8).soil, 0.8);
    assert.equal(bodyScrapeState([{ speed: 20, load: 8000 }], 0, out), out, 'reuses the substep output');
  });

  it('scales structural snaps by damage state and knocks by closing speed', () => {
    assert.equal(structuralSnapSeverity({ type: 'gearDamage', state: 'normal' }), 0);
    assert.ok(structuralSnapSeverity({ type: 'gearDamage', state: 'damaged' })
      < structuralSnapSeverity({ type: 'gearDamage', state: 'collapsed' }));
    assert.ok(structuralSnapSeverity({ type: 'bodyDamage', state: 'damaged' })
      < structuralSnapSeverity({ type: 'bodyDamage', state: 'failed' }));
    assert.ok(bodyContactKnockSeverity([{ sinkRate: 0.2 }]) < bodyContactKnockSeverity([{ sinkRate: 0.2 }, { sinkRate: 4 }]));
  });
});

const forward = sim => new THREE.Vector3(0, 0, -1).applyQuaternion(sim.quaternion);
const ground = sim => sim.currentTerrain.getHeight(sim.position.x, sim.position.z);

/** Production C172 contact solver and integrator; records the audio calls and scrape level per substep. */
function fly(setup, steps) {
  const sim = createHeadlessSimulation({ aircraftId: 'C172' });
  sim.setPreset('runway');
  const calls = [];
  sim.audio = new Proxy({}, { get: (_, name) => (...args) => calls.push([name, ...args]) });
  sim.lastOnGround = false;
  sim.airborneTime = 5;
  sim.controls.throttle = 0;
  setup(sim);
  const levels = [];
  for (let i = 0; i < steps && !sim.isCrashed; i++) {
    sim.integratePhysics(1 / 120);
    levels.push(sim.telemetry.bodyScrape?.level ?? 0);
  }
  const sounding = levels.map(level => level > 0);
  return { sim, calls, levels, scraped: sounding.filter(Boolean).length,
    lastScrape: sounding.lastIndexOf(true), named: name => calls.filter(call => call[0] === name) };
}
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

describe('C172 contact sound comparison', () => {
  const graze = () => fly(sim => {
    sim.position.y = ground(sim) + 3;
    sim.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.6));
    sim.linearVelocity.copy(forward(sim)).multiplyScalar(30);
    sim.linearVelocity.y = -1;
    sim.controls.throttle = 0.6;
    sim.controls.aileron = -0.6;
  }, 240);
  const belly = () => fly(sim => {
    sim.gear.contacts.forEach(contact => { contact.damage = 1; contact.damageState = 'collapsed'; });
    sim.position.y = ground(sim) + 0.6;
    sim.linearVelocity.copy(forward(sim)).multiplyScalar(25);
    sim.linearVelocity.y = -0.5;
  }, 1200);

  it('knocks and briefly scrapes a wingtip graze, then stops on separation', () => {
    const run = graze();
    assert.equal(run.named('playBodyContactKnock').length, 1);
    assert.ok(run.scraped > 10 && run.scraped < 120, `graze scraped ${run.scraped} substeps`);
    assert.ok(run.lastScrape < run.levels.length - 60, 'silent once the wing lifts clear');
    assert.ok(run.levels.slice(run.lastScrape + 1).every(level => level === 0));
  });

  it('holds a louder belly scrape for the whole slide and releases it at rest', () => {
    const run = belly();
    const tip = graze();
    const level = values => median(values.filter(value => value > 0));
    assert.ok(run.scraped > 4 * tip.scraped, `belly ${run.scraped} vs graze ${tip.scraped}`);
    assert.ok(level(run.levels) > level(tip.levels));
    assert.ok(run.sim.linearVelocity.length() < 0.5 && run.levels.at(-1) === 0, 'stopped slide is silent');
  });

  it('releases a slide that a preset reset interrupts', () => {
    const run = fly(sim => {
      sim.gear.contacts.forEach(contact => { contact.damage = 1; contact.damageState = 'collapsed'; });
      sim.position.y = ground(sim) + 0.6;
      sim.linearVelocity.copy(forward(sim)).multiplyScalar(25);
    }, 120);
    const scrape = run.sim.telemetry.bodyScrape;
    assert.ok(scrape.level > 0);
    run.sim.setPreset('runway');
    assert.equal(scrape.level, 0, 'a frozen lobby does not keep playing the last slide');
  });

  it('keeps the wheel touchdown free of scrape and reports broken legs as snaps', () => {
    const firm = fly(sim => {
      sim.position.y = ground(sim) + 1.6;
      sim.linearVelocity.copy(forward(sim)).multiplyScalar(28);
      sim.linearVelocity.y = -4.5;
    }, 240);
    assert.equal(firm.scraped, 0);
    const snaps = firm.named('playStructuralSnap');
    assert.ok(snaps.length >= 1 && snaps.every(([, severity]) => severity > 0));
  });

  it('ditches with a water impact scaled by the entry and no scrape', () => {
    const ditch = sink => fly(sim => {
      sim.currentTerrain.getHeight = () => -40;
      sim.currentTerrain.getWaterLevel = () => 0;
      sim.position.y = 1.5;
      sim.linearVelocity.copy(forward(sim)).multiplyScalar(28);
      sim.linearVelocity.y = sink;
    }, 240);
    const gentle = ditch(-1);
    const splashes = gentle.named('playWaterSplash');
    assert.equal(splashes.length, 1);
    assert.ok(splashes[0][1] > 0.2 && splashes[0][1] < 1);
    assert.equal(gentle.scraped, 0);
  });
});
