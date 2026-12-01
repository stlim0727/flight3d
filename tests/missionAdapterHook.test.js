import test from 'node:test';
import assert from 'node:assert/strict';
import { MissionRunner } from '../src/arena/MissionRunner.js';
import { PilotMissionAdapter } from '../src/arena/PilotMissionAdapter.js';
import { createMissionManifest } from '../src/arena/missionConfig.js';
import { installVesselDeckSurface, clearVesselDeckSurface } from '../src/arena/missionAdapterApi.js';
import { createGroundSurfaceQueries } from '../src/environment/TerrainProvider.js';

const adapterMethods = () => ({
  async prepare() {}, acquire() {}, apply() {}, step() {}, snapshot() {}, pose() {}, release() {},
});

test('registered adapter receives the explicit core API and built-ins stay default', async () => {
  const sim = { clearCrashState() {}, beginFlightRecording() {} };
  const selector = new PilotMissionAdapter(sim);
  let seen = null;
  selector.registerMissionAdapter('carrier-landing-v1', ({ sim: bridgeSim, options, core }) => {
    seen = { bridgeSim, missionId: options.missionId, core };
    return { ...adapterMethods(), prepare: async () => ({ manifest: {} }) };
  });
  const result = await selector.prepare({ missionId: 'carrier-landing-v1' });
  assert.deepEqual(result, { manifest: {} });
  assert.equal(seen.bridgeSim, sim);
  assert.equal(seen.missionId, 'carrier-landing-v1');
  assert.equal(typeof seen.core.carrierTrap.update, 'function');
  assert.equal(typeof seen.core.installVesselDeckSurface, 'function');
  assert.equal(selector.current.constructor.name, 'Object');

  const builtIn = new PilotMissionAdapter(sim);
  await assert.rejects(builtIn.prepare({ missionId: 'takeoff-basic-v1' }), /setAirport/);
});

test('runner uses an adapter-provided evaluator instead of the built-in mission types', async () => {
  const manifest = { ...createMissionManifest('takeoff'), id: 'carrier-landing-v1', type: 'carrier-landing' };
  let judged = 0;
  const adapter = {
    ...adapterMethods(),
    async prepare() { return { manifest }; },
    snapshot(tick) {
      return { tick, iasKnots: 130, groundSpeedKnots: 128, pitchDeg: 3, rollDeg: 0, headingDeg: 270,
        vsiFpm: -400, radioAltFt: 200, altitudeFt: 240, tasKnots: 135, pitchRateDegS: 0,
        rollRateDegS: 0, yawRateDegS: 0, runwayS: -100, centerlineOffsetM: 0,
        heightAboveRunwayM: 100, weightOnWheels: false, crashed: false, damaged: false, bodyContact: false,
        elevator: 0, aileron: 0, rudder: 0, throttle: 0.5, brakes: 0,
        gearContacts: ['nose', 'mainLeft', 'mainRight'].map(id => ({ id, grounded: false,
          runwayS: -100, centerlineOffsetM: 0, sinkRateMs: 0 })) };
    },
    createEvaluator() {
      return { update(snapshot) {
        judged++;
        return { status: snapshot.tick >= 1 ? 'succeeded' : 'running', reason: snapshot.tick >= 1 ? 'trapped' : null,
          vesselId: 'cv6', tick: snapshot.tick };
      } };
    },
  };
  const host = { async start() {}, async tick() { return { elevator: 0, aileron: 0, rudder: 0, throttle: 0.5, brakes: 0 }; }, stop() {} };
  const runner = new MissionRunner(adapter, { hostFactory: () => host, yieldFrame: async () => {} });
  const record = await runner.start('source');
  assert.equal(record.status, 'succeeded');
  assert.equal(record.result.vesselId, 'cv6');
  assert.equal(judged, 1);
});

test('malformed adapter factories and evaluators fail before flight', async () => {
  const sim = { clearCrashState() {}, beginFlightRecording() {} };
  const selector = new PilotMissionAdapter(sim);
  assert.throws(() => selector.registerMissionAdapter('bad', 42), /invalid mission adapter registration/);
  selector.registerMissionAdapter('bad', () => ({}));
  await assert.rejects(selector.prepare({ missionId: 'bad' }), /invalid mission adapter/);
});

test('vessel deck provider keeps real terrain normals outside the deck', () => {
  const terrainNormal = { x: 0.6, y: 0.8, z: 0 };
  const deckVelocity = { x: 0, y: 0, z: -11.3 };
  const sim = { currentTerrain: { getHeight: () => 0, getNormal: () => terrainNormal } };
  const addonVessels = {
    wrapTerrainHeight: base => (x, z) => (x === 0 ? Math.max(base(x, z), 12) : base(x, z)),
    deckSurfaceAt: (x, z) => (x === 0 ? { heightM: 12, deckVelocity } : null),
  };
  installVesselDeckSurface(sim, addonVessels);
  const queries = createGroundSurfaceQueries({
    getTerrain: () => sim.currentTerrain,
    getOverride: () => sim.terrainProviderOverride,
  });
  const deckNormal = queries.getGroundNormal(0, 0);
  assert.ok(Math.abs(deckNormal.y - 1) < 1e-9);
  assert.equal(queries.getGroundVelocity(0, 0), deckVelocity);
  assert.equal(queries.getGroundVelocity(50, 50), null);
});

test('mission adapter wrapper forwards release reason to the current adapter', () => {
  const selector = new PilotMissionAdapter({});
  const released = [];
  selector.current = { release(reason) { released.push(reason); } };
  selector.release('trapped');
  selector.release();
  assert.deepEqual(released, ['trapped', null]);
});

test('nested deck providers restore the scenario provider on release', () => {
  const sim = { currentTerrain: { getHeight: () => 0 } };
  const addonVessels = {
    wrapTerrainHeight: base => base,
    deckSurfaceAt: () => ({ heightM: 12 }),
  };
  const scenarioProvider = installVesselDeckSurface(sim, addonVessels);
  const missionProvider = installVesselDeckSurface(sim, addonVessels);
  assert.equal(sim.terrainProviderOverride, missionProvider);
  clearVesselDeckSurface(sim, missionProvider);
  assert.equal(sim.terrainProviderOverride, scenarioProvider);
  clearVesselDeckSurface(sim, scenarioProvider);
  assert.equal(sim.terrainProviderOverride, null);
});
