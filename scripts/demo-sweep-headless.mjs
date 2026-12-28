#!/usr/bin/env node
/**
 * @file Rendererless demo sweep for the CI gate.
 *
 * Flies the same production director, physics, terrain and routes as
 * scripts/demo-sweep.mjs, but in Node through createHeadlessSimulation(). It
 * deliberately uses the same abnormality rules and baseline so its verdict has
 * the same meaning; WebGL, DOM, audio and camera only affect presentation.
 *
 *   node scripts/demo-sweep-headless.mjs [--tier core|full|all] [--only id,id]
 *   Environment: TIER ONLY SLICE ARTIFACT_DIR STRICT
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHeadlessSimulation } from '../src/core/HeadlessSimulation.js';
import { DemoFlightDirector } from '../src/director/DemoFlightDirector.js';
import { stepPhysics } from '../src/core/physicsTiming.js';
import { FlightWarnings } from '../src/systems/FlightWarnings.js';
import { createLuklaFixture } from '../tests/helpers/luklaFixture.js';
import { ROUTES, routesForTier } from './lib/demoSweepSpec.mjs';
import { createState, classifySample, finalizeRoute } from './lib/abnormalityChecks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_FILE = path.join(ROOT, 'scripts', 'demo-sweep-baseline.json');
const argv = process.argv.slice(2);

function take(name, fallback) {
  const index = argv.indexOf(name);
  if (index < 0 || !argv[index + 1] || argv[index + 1].startsWith('--')) return fallback;
  const value = argv[index + 1];
  argv.splice(index, 2);
  return value;
}

const TIER = take('--tier', process.env.TIER || 'core');
const ONLY = String(take('--only', process.env.ONLY || '')).split(',').map(id => id.trim()).filter(Boolean);
const SLICE = Number(process.env.SLICE || 0.25);
const STRICT = argv.includes('--strict') || process.env.STRICT === '1';
const IDLE_SLICES = 4;
const ARTIFACT_DIR = process.env.ARTIFACT_DIR || path.join(ROOT, '.cache', 'demo-sweep');

const selected = ROUTES.filter(route => (ONLY.length ? ONLY.includes(route.id) : routesForTier(TIER).some(selectedRoute => selectedRoute.id === route.id)));
if (!selected.length) throw new Error(`no demo routes selected for tier ${TIER}${ONLY.length ? ` / ${ONLY.join(',')}` : ''}`);

const n = (value, digits = 2) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : null);
const surfaceAt = (sim, x, z) => Math.max(sim.currentTerrain?.getHeight?.(x, z) ?? 0, sim.water?.waterLevel ?? -Infinity);

function sampleSimulator(sim, stages, touchdowns, warnings) {
  const director = sim.demoDirector, tel = sim.telemetry, controls = sim.controls;
  const position = sim.position;
  const surface = surfaceAt(sim, position.x, position.z);
  return {
    simTime: n(director.totalTimer), active: director.isActive, stage: director.currentStage,
    stageTransitions: stages.splice(0), aircraft: sim.currentAircraftId,
    finite: [...position.toArray(), ...sim.quaternion.toArray(), ...sim.linearVelocity.toArray(),
      ...sim.angularVelocity.toArray(), ...Object.values(sim.gear.bodyDamage)].every(Number.isFinite),
    crashed: Boolean(sim.isCrashed),
    crashType: sim.crashResult?.type ?? null, crashDescription: sim.crashResult?.description ?? null,
    iasKnots: n(tel.iasKnots, 1), mach: n(tel.mach, 3), altitudeFt: n(tel.altitudeFt, 0),
    radioAltFt: n(tel.radioAltFt, 0), pitchDeg: n(tel.pitchDeg, 1), rollDeg: n(tel.rollDeg, 1),
    headingDeg: n(tel.headingDeg, 1), gForce: n(tel.gForce), vsiFpm: n(tel.vsiFpm, 0),
    angularRates: sim.angularVelocity.toArray().map(rate => n(rate, 3)),
    onGround: Boolean(tel.onGround), groundSpeedMs: n(Math.hypot(sim.linearVelocity.x, sim.linearVelocity.z)),
    position: [n(position.x, 1), n(position.y, 1), n(position.z, 1)],
    aglM: n(position.y - surface, 1),
    onRunway: sim.currentAirport?.isOnRunway ? Boolean(sim.currentAirport.isOnRunway(position.x, position.z)) : null,
    inSafetyArea: sim.currentAirport?.isRunwaySafetyArea ? Boolean(sim.currentAirport.isRunwaySafetyArea(position.x, position.z)) : null,
    stalled: Boolean(tel.isStalled), landingIncident: Boolean(sim.landingIncident),
    gearStates: sim.gear.contacts.map(contact => contact.damageState),
    gearDamageMax: n(Math.max(0, ...sim.gear.contacts.map(contact => contact.damage)), 4),
    bodyContacts: (tel.bodyContacts || []).map(contact => contact.id),
    touchdowns: touchdowns.splice(0), warningIds: [...warnings],
    spoilers: n(sim.aero.spoilers), reverser: n(sim.engines.reverserDeployment),
    brakes: n(controls.brakes), throttle: n(controls.throttle),
    controlsDisabled: Boolean(controls.aircraftControlsDisabled),
    virtualInputs: { elevator: controls.virtualElevator, aileron: controls.virtualAileron,
      rudder: controls.virtualRudder, brakes: controls.virtualBrakes },
    result: director.getActiveScenario?.()?.result ?? null,
  };
}

function flyRoute(route, baseline) {
  const routeStarted = Date.now();
  const stages = [], touchdowns = [], warnings = new Set();
  // Stage 0/ESTABLISH is entered by start(); instrument before arming so that entry
  // is not lost. The browser sweep uses the same hook for every stage transition.
  const sim = createHeadlessSimulation(route.airport === 'lukla'
    ? { aircraftId: route.aircraft, airportId: route.airport, ...createLuklaFixture() }
    : { aircraftId: route.aircraft, airportId: route.airport });
  Object.assign(sim.cameraSystem, { setMode() {}, resetDroneOrbit() {}, resetLook() {}, setCustomViewUpdater() {} });
  Object.assign(sim, {
    scene: { add() {}, remove() {} },
    lobby: {},
    sky: { setTimeOfDay() {}, getSunDirection: () => ({}) },
    water: { setSunDirection() {}, waterLevel: 0 },
    cockpitInteriorStatus: () => 'ready',
    flightWarnings: new FlightWarnings(route.aircraft),
  });
  if (route.profile === 'sihwa-tour') {
    const features = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/scenery/incheon/sihwa/features.json'), 'utf8'));
    sim.currentTerrain.region = { features, getHeight: () => 0 };
  }
  sim.demoDirector = new DemoFlightDirector(sim);
  const setStage = sim.demoDirector.setStage.bind(sim.demoDirector);
  sim.demoDirector.setStage = (stage, options) => { stages.push(stage); return setStage(stage, options); };
  const startResult = sim.demoDirector.start(route.airport, route.profile);
  if (startResult === false || !sim.demoDirector.isActive) throw new Error(`the demo menu refused ${route.id}`);
  if (sim.currentAircraftId !== route.aircraft) throw new Error(`setAircraft did not stick: ${sim.currentAircraftId}`);
  if (sim.activeAirport !== route.airport) throw new Error(`setAirport did not stick: ${sim.activeAirport}`);
  if (sim.demoDirector.profile !== route.profile) throw new Error(`the lobby resolved profile "${route.profile}" to "${sim.demoDirector.profile}"`);
  const updateGear = sim.gear.update.bind(sim.gear);
  sim.gear.update = (...args) => {
    const result = updateGear(...args);
    for (const contact of result?.touchdownContacts || []) {
      touchdowns.push({ id: contact.id, sink: Number(Number(contact.sinkRate).toFixed(2)) });
    }
    return result;
  };
  const updateWarnings = sim.flightWarnings.update.bind(sim.flightWarnings);
  sim.flightWarnings.update = (...args) => {
    const active = updateWarnings(...args) || [];
    for (const warning of active) warnings.add(warning.id);
    return active;
  };

  const state = createState(route, { sliceSeconds: SLICE });
  const substeps = Math.max(1, Math.round(SLICE * sim.physicsHz));
  const ceiling = Math.ceil(route.budgetSimSeconds / SLICE) + IDLE_SLICES;
  let slices = 0, inactive = 0;
  for (let i = 0; i < substeps; i += 1) stepPhysics(sim);
  if (sim.demoDirector.waitingForTerrain) throw new Error(`${route.id}: terrain did not load`);
  while (inactive < IDLE_SLICES && slices < ceiling) {
    const sample = sampleSimulator(sim, stages, touchdowns, warnings);
    slices += 1;
    classifySample(sample, state);
    inactive = sample.active ? 0 : inactive + 1;
    warnings.clear();
    for (let i = 0; i < substeps; i += 1) stepPhysics(sim);
  }
  const outcome = finalizeRoute(state, { baseline, strict: STRICT });
  outcome.samples = slices;
  outcome.simSeconds = n(state.last?.simTime ?? 0);
  outcome.wallSeconds = Number(((Date.now() - routeStarted) / 1000).toFixed(1));
  outcome.attempt = 1;
  outcome.route = { aircraft: route.aircraft, airport: route.airport, profile: route.profile, scenario: route.scenario };
  return outcome;
}

const baseline = fs.existsSync(BASELINE_FILE) ? JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')) : {};
const started = Date.now();
const report = {
  generatedAt: new Date().toISOString(), tier: TIER, strict: STRICT, shots: false,
  sliceSeconds: SLICE, server: 'rendererless', chrome: `node ${process.version}`, routes: [],
};
for (const route of selected) {
  try {
    report.routes.push(flyRoute(route, baseline));
  } catch (error) {
    report.routes.push({
      id: route.id, tier: route.tier, finished: false, fails: [`DRIVER ${route.id}: ${error.message}`],
      reports: [], knownIssues: [], measures: {}, warningSeconds: {}, touchdowns: [], visitedStages: [],
      samples: 0, simSeconds: 0, wallSeconds: 0, attempt: 1,
      route: { aircraft: route.aircraft, airport: route.airport, profile: route.profile, scenario: route.scenario },
    });
  }
  const outcome = report.routes.at(-1);
  const verdict = outcome.fails.length ? 'FAIL' : (outcome.knownIssues?.length ? 'KNOWN' : (STRICT && outcome.reports.length ? 'WARN' : 'pass'));
  console.log(`  ${verdict} ${outcome.id} · ${outcome.simSeconds}s sim in ${outcome.wallSeconds}s wall (${outcome.samples} slices)`
    + `${outcome.fails.length ? ` → ${outcome.fails[0]}` : ''}`);
}
report.summary = {
  tier: TIER, routes: report.routes.length,
  fails: report.routes.reduce((sum, route) => sum + route.fails.length, 0),
  reports: report.routes.reduce((sum, route) => sum + route.reports.length, 0),
  known: report.routes.reduce((sum, route) => sum + (route.knownIssues?.length ?? 0), 0),
  wallSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
};
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
fs.writeFileSync(path.join(ARTIFACT_DIR, 'demo-sweep-report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(`${report.summary.routes} route(s): ${report.summary.fails} fail(s), ${report.summary.reports} report(s), `
  + `${report.summary.known} known issue(s) in ${report.summary.wallSeconds}s wall — `
  + `${path.join(ARTIFACT_DIR, 'demo-sweep-report.json')}`);
if (report.summary.fails || (STRICT && report.summary.reports)) process.exitCode = 1;
