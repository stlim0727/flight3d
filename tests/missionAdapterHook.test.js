import test from 'node:test';
import assert from 'node:assert/strict';
import { createHeadlessSimulation } from '../src/core/HeadlessSimulation.js';
import { MissionRunner } from '../src/arena/MissionRunner.js';
import { PilotMissionAdapter } from '../src/arena/PilotMissionAdapter.js';
import { createCarrierRecoveryAdapter } from '../src/arena/CarrierRecoveryAdapter.js';
import { createMissionManifest } from '../src/arena/missionConfig.js';
import { installVesselDeckSurface, clearVesselDeckSurface } from '../src/arena/missionAdapterApi.js';
import { createGroundSurfaceQueries } from '../src/environment/TerrainProvider.js';
import { effectiveCarrierTrapLimits } from '../src/arena/carrierTrap.js';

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

test('headless physics uses firm runway contact only within the active vessel deck', () => {
  const sim = createHeadlessSimulation({ aircraftId: 'C172' });
  sim.setPreset('cruise');
  sim.currentAirport.isOnRunway = x => x === 100;
  sim.currentAirport.isRunwaySafetyArea = x => x === 100 || x === 200;

  let deckCenter = 0;
  const deckSurfaceAt = x => Math.abs(x - deckCenter) < 10 ? { heightM: 16.5 } : null;
  const provider = installVesselDeckSurface(sim, {
    wrapTerrainHeight: base => (x, z) => deckSurfaceAt(x)?.heightM ?? base(x, z),
    deckSurfaceAt,
  });
  sim.integratePhysics(sim.physicsDt);
  const { isOnRunway, isRunwaySafetyArea } = sim._envCallbacks;

  assert.equal(isOnRunway(0, 0), true);
  assert.equal(isRunwaySafetyArea(0, 0), true);
  assert.equal(isOnRunway(100, 0), true);
  assert.equal(isOnRunway(200, 0), false);
  assert.equal(isRunwaySafetyArea(200, 0), true);
  assert.equal(isRunwaySafetyArea(300, 0), false);

  deckCenter = 300;
  assert.equal(isOnRunway(0, 0), false);
  assert.equal(isOnRunway(300, 0), true);
  clearVesselDeckSurface(sim, provider);
  assert.equal(isOnRunway(300, 0), false);
  assert.equal(isRunwaySafetyArea(300, 0), false);
});

test('mission adapter wrapper forwards release reason to the current adapter', () => {
  const selector = new PilotMissionAdapter({});
  const released = [];
  selector.current = { release(reason) { released.push(reason); } };
  selector.release('trapped');
  selector.release();
  assert.deepEqual(released, ['trapped', null]);
});

function carrierRecoveryFixture() {
  const sim = {
    addonVessels: {
      vessels: [{
        id: 'cv6', position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
        headingDeg: 270, worldToLocalXZ: (x, z) => ({ lx: x, lz: z }),
      }],
      missionOwned: false,
      views: new Map(),
      wrapTerrainHeight: base => base,
      deckSurfaceAt: () => null,
    },
    controls: {
      aircraftControlsDisabled: false, inputBlocked: false, pitchTrim: 1, throttle: 0.1,
      elevator: 0.2, aileron: 0.3, rudder: 0.4, brakes: 0.5, mouseControl: false,
      clearVirtualInputs() {}, setAircraftControlsDisabled() {}, setVirtualInput() {},
      setParkingBrake() {}, releaseAllKeys() {},
    },
    aero: { flapsIndex: 0, spoilers: 1, pitchTrim: 1, windWorld: { set() {} },
      setFlapPosition(value) { this.flapsIndex = value; } },
    gear: { gearState: 0, targetGearState: 0, setGearTarget(value) { this.targetGearState = value ? 1 : 0; } },
    engines: { reverserActive: false, setReverser() {}, setThrottle() {}, settleSpool() {} },
    autopilot: { master: false, disengage() {} },
    clearCrashState() {},
    physicsDt: 1 / 120,
    position: { x: 0, y: 0, z: 0, set() {}, toArray: () => [0, 0, 0] },
    linearVelocity: { x: 0, y: 0, z: 0, set() {} },
    angularVelocity: { x: 0, y: 0, z: 0, set() {} },
    quaternion: { toArray: () => [0, 0, 0, 1] },
    currentAircraftId: 'test',
    setAircraft() {},
    aircraft: { group: { position: { copy() {} }, quaternion: { copy() {} }, updateMatrixWorld() {} } },
    renderPose: { reset() {} },
    flightWarnings: { reset() {} },
    syncFlowUi() {},
  };
  return { sim, adapter: createCarrierRecoveryAdapter({
    sim,
    options: {
      missionId: 'carrier-landing-v1',
      scenarioDescriptor: {
        start: { latitude: 0, longitude: -177.314 },
        pilotProfile: { missionId: 'carrier-landing-v1' },
        objectives: [{ id: 'trap', type: 'land-on-vessel', vesselId: 'cv6' }],
        vessels: [{ id: 'cv6', start: { latitude: 0, longitude: -177.33, headingDeg: 270 } }],
      },
      aircraftDescriptor: { id: 'test' },
      vesselDescriptor: { flightDeck: { heightM: 12, lengthM: 200, widthM: 30,
        arrestorZone: { minZ: 20, maxZ: 120 } } },
      origin: { latitude: 0, longitude: 0 },
    },
    core: {
      carrierTrap: { effectiveLimits: effectiveCarrierTrapLimits },
      geospatial: { wgs84ToLocal: (lat, lon) => [0, lon === -177.314 ? 500 : 0] },
      physics: {
        Atmosphere: { getConditions: () => ({ densityRatio: 1 }), msToKnots: v => v * 2, tasToIas: v => v, metersToFeet: v => v * 3 },
        attitudeFromQuaternion: () => ({ headingDeg: 270, pitchDeg: 0, rollDeg: 0 }),
        solveTrim: () => ({ feasible: true, handsOffFeasible: true, tas: 60, alphaDeg: 3,
          handsOffTrimDeg: 2, throttle: 0.5 }),
        setAttitude() {},
      },
      installVesselDeckSurface() {},
      clearVesselDeckSurface() {},
    },
  }) };
}

test('a trapped carrier recovery keeps the landed configuration on release', async () => {
  const { sim, adapter } = carrierRecoveryFixture();
  await adapter.prepare();
  adapter.acquire();
  assert.equal(sim.gear.targetGearState, 1);
  assert.equal(sim.aero.flapsIndex, 0);

  adapter.release('trapped');
  assert.equal(sim.gear.gearState, 1, 'wheels stay down after a trapped landing');
  assert.equal(sim.gear.targetGearState, 1, 'gear does not retract after release');
  assert.equal(sim.aero.flapsIndex, 0, 'landing flaps stay selected after release');
  assert.equal(sim.aero.spoilers, 0, 'spoilers stay stowed after release');
  assert.equal(sim.controls.pitchTrim, 2, 'a trapped aircraft keeps its landing trim');
  assert.equal(sim.controls.throttle, 0.1, 'a trapped aircraft keeps a usable throttle setting with controls live');
  assert.equal(sim.controls.inputBlocked, false, 'the pilot can resume flying after a trap');
  assert.equal(sim.controls.aircraftControlsDisabled, false);
  assert.equal(sim.controls.brakes, 0);

  sim.gear.setGearTarget(0);
  sim.aero.setFlapPosition(1);
  adapter.prepare();
  adapter.release('manual-takeover');
  assert.equal(sim.gear.targetGearState, 0, 'an aborted recovery still restores the pre-mission gear');
  assert.equal(sim.aero.flapsIndex, 1);
});

test('arrestor wire slows the airframe without propping it above its gear', async () => {
  const { sim, adapter } = carrierRecoveryFixture();
  await adapter.prepare();
  adapter.acquire();
  sim.gear.gearState = 1;
  // Level spawn clearance sits above a tailwheel airframe's three-point resting height.
  sim.gear.cgGroundHeightM = 2.2;
  sim.gear.contacts = [{ id: 'mainLeft', isGrounded: true, worldPos: { x: 0, y: 12, z: 80 }, sinkRateMs: 0 }];
  sim.addonVessels.update = () => {};
  sim.addonVessels.deckSurfaceAt = () => ({ vesselId: 'cv6', heightM: 12, inArrestorZone: true,
    deckVelocity: { x: 0, y: 0, z: 0 } });
  sim.integratePhysics = () => {};
  sim.position.x = 0;
  sim.position.z = 80;
  sim.position.y = 12 + 1.56;
  sim.linearVelocity.z = -40;
  sim.linearVelocity.y = -0.4;

  adapter.snapshot(1);
  adapter.step();

  assert.ok(Math.abs(sim.linearVelocity.z - (-40 + 18 * sim.physicsDt)) < 1e-9, 'the wire decelerates the deck-relative speed');
  assert.equal(sim.position.y, 12 + 1.56, 'the gear, not a CG floor, supports the airframe');
  assert.equal(sim.linearVelocity.y, -0.4, 'the gear owns the vertical rebound');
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
