import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { applyDeclaredTimeOfDay } from '../src/config/simulatorPreferences.js';
import { installPresetSpawner } from '../src/core/PresetSpawner.js';
import { createSimulatorScenarioStart } from '../src/core/simulatorScenarioStart.js';
import { SimulatorClass } from './helpers/simulatorClass.js';
import { GameFlowController } from '../src/ui/GameFlowController.js';
import { declaredScenarioTimeOfDay, publishedScenarioById } from '../src/addons/scenarioPackBinding.js';
import { SkyAtmosphere } from '../src/environment/SkyAtmosphere.js';
import { WaterOcean } from '../src/environment/WaterOcean.js';

function packState({ scenario = null, fallback = null, pack = null, selected = 'pacific/scenario/cv6-carrier-landing' } = {}) {
  return {
    scenarios: [{ packId: 'pacific/scenario/cv6-carrier-landing', timeOfDay: scenario }],
    defaultScenario: { packId: 'pacific/scenario/midway-dogfight', timeOfDay: fallback },
    pack: { timeOfDay: pack },
    selected,
  };
}

test('declared sortie hour prefers the selected scenario over pack defaults', () => {
  const state = packState({ scenario: 8.5, fallback: 11, pack: 14 });
  assert.equal(declaredScenarioTimeOfDay(state, 'pacific/scenario/cv6-carrier-landing'), 8.5);
  assert.equal(declaredScenarioTimeOfDay(state, 'pacific/scenario/midway-dogfight'), 11);
  assert.equal(declaredScenarioTimeOfDay(packState({ fallback: 11, pack: 14 }), 'missing'), 11);
  assert.equal(declaredScenarioTimeOfDay(packState({ pack: 14 }), 'missing'), 14);
  assert.equal(declaredScenarioTimeOfDay(packState(), 'missing'), null);
  assert.equal(declaredScenarioTimeOfDay(packState({ scenario: 24 }), 'pacific/scenario/cv6-carrier-landing'), null);
});

test('published scenario links resolve exact catalog IDs and short IDs', () => {
  const scenario = { id: 'long-final', packId: 'pacific/scenario/cv6-long-final' };
  const state = { scenarios: [scenario], defaultScenario: scenario };
  assert.equal(publishedScenarioById(state, scenario.packId), scenario);
  assert.equal(publishedScenarioById(state, scenario.id), scenario);
  assert.equal(publishedScenarioById(state, 'misspelled'), null);
  assert.equal(publishedScenarioById(null, scenario.packId), null);
});

test('an exclusive pack keeps its region origin through the CV-6 scenario handoff', async () => {
  const origin = { latitude: 28.21, longitude: -177.38 };
  const bookmarkOrigin = { latitude: 28.19, longitude: -177.318 };
  const origins = [];
  const sim = {
    lobby: { airport: 'coastal', aircraft: 'F6F', preset: 'cruise', mapPlan: {
      state: 'cruise', pointId: 'scenario:pacific/scenario/cv6-carrier-landing',
    } },
    activePackState: { mode: 'exclusive', backdropRegion: { origin } },
    pinnedAddonPack: null,
    activeAirport: 'coastal', currentAircraftId: 'F6F',
    sky: { timeOfDay: 12 }, demoDirector: { userTimeOfDayOverridden: true },
    devRunner: { stop() {} }, shadowDemo: { stop() {} }, replayDirector: { stop() {} },
    gameFlow: new GameFlowController(),
    setCustomWorldOrigin(value) { origins.push(value); },
    setPreset() { this.beginFlightRecording(); },
    beginFlightRecording() {},
  };

  await createSimulatorScenarioStart(sim).start();

  assert.deepEqual(origins, [origin], 'the pack origin stays mounted across the flight start');
  assert.notDeepEqual(origins[0], bookmarkOrigin);
});

test('a map origin applies when the pack has no backdrop origin', async () => {
  const scenarioOrigin = { latitude: 28.19, longitude: -177.318 };
  const origins = [];
  const sim = {
    lobby: { airport: 'coastal', aircraft: 'F6F', preset: 'cruise', mapPlan: {
      state: 'cruise', pointId: 'scenario:pacific/scenario/cv6-carrier-landing',
      point: { ...scenarioOrigin, headingDeg: 270, altitudeM: 1200 },
    } },
    activePackState: null,
    pinnedAddonPack: { scenarios: [{ packId: 'pacific/scenario/cv6-carrier-landing', origin: scenarioOrigin }] },
    activeAirport: 'coastal', currentAircraftId: 'F6F',
    sky: { timeOfDay: 12 }, demoDirector: { userTimeOfDayOverridden: true },
    devRunner: { stop() {} }, shadowDemo: { stop() {} }, replayDirector: { stop() {} },
    gameFlow: new GameFlowController(),
    setCustomWorldOrigin(value) { origins.push(value); },
    setPreset() { this.beginFlightRecording(); },
    applyMapSpawn() {},
    beginFlightRecording() {},
  };

  await createSimulatorScenarioStart(sim).start();

  assert.deepEqual(origins, [scenarioOrigin], 'a map origin applies when no pack backdrop origin exists');
});

test('carrier recovery skips the terrain wait for the provisional cruise pose', async () => {
  const origin = { latitude: 28.21, longitude: -177.38 };
  const scenario = { packId: 'pacific/scenario/cv6-long-final', recovery: 'carrier-landing-v1' };
  const point = { id: `scenario:${scenario.packId}`, ...origin, headingDeg: 270, altitudeM: 100 };
  const events = [];
  const sim = {
    lobby: { airport: 'coastal', aircraft: 'F6F', preset: 'cruise', mapPlan: { state: 'cruise', pointId: point.id, point } },
    activePackState: { backdropRegion: { origin } },
    pinnedAddonPack: { scenarios: [scenario] },
    activeAirport: 'coastal', currentAircraftId: 'F6F',
    devRunner: { stop() {} }, shadowDemo: { stop() {} }, replayDirector: { stop() {} },
    gameFlow: new GameFlowController(),
    position: { x: 0, y: 100, z: 0 },
    currentTerrain: {},
    setPreset() {},
    applyMapSpawn() { events.push('map-spawn'); },
    ensureGeographicLayers() { assert.fail('carrier spawn must not wait at the provisional cruise pose'); },
    startAddonScenario(descriptor) { assert.equal(descriptor, scenario); events.push('vessels'); },
    startAddonScenarioMission(descriptor) { assert.equal(descriptor, scenario); events.push('recovery'); },
  };
  await createSimulatorScenarioStart(sim).start();
  assert.deepEqual(events, ['map-spawn', 'vessels', 'recovery']);
});

test('declared time reaches water lighting uniforms at the first frame for day and night', () => {
  for (const { hours, daylight } of [{ hours: 10.5, daylight: true }, { hours: 0.5, daylight: false }]) {
    const frames = [];
    for (const tileCache of [null, { cached: true }]) {
      const water = new WaterOcean(2000, 32);
      const sky = new SkyAtmosphere(new THREE.Scene(), null, water, { deferHdr: true });
      const sim = {
        sky, water, foliage: null,
        openWorldSurface: tileCache,
        currentTerrain: { openWorld: tileCache },
        world: { customOrigin: { latitude: 28.19, longitude: -177.318 } },
      };

      assert.equal(applyDeclaredTimeOfDay(sim, hours), true);
      assert.equal(sim.sky.timeOfDay, hours);
      assert.equal(sim.deviceTimeOfDay, false);

      // First visible frame: the same sync the render loop performs on frame 1.
      sky.updateSun();
      water.syncWithAtmosphere(sky);
      const uniforms = water.material.uniforms;
      frames.push({
        hours: sim.sky.timeOfDay,
        sunY: uniforms.uSunDir.value.y,
        fog: uniforms.uFogColor.value.getHex(),
        origin: sim.world.customOrigin,
      });
      assert.ok(Number.isFinite(uniforms.uSunDir.value.y));
      assert.equal(uniforms.uDaylightScale.value, 1);
      if (daylight) {
        assert.ok(uniforms.uSunDir.value.y > 0.05, 'day input keeps the sun above the horizon');
        assert.ok(uniforms.uFogColor.value.b > 0.4, 'day haze stays bright in the reflection');
      } else {
        assert.ok(uniforms.uSunDir.value.y < 0, 'night input puts the sun below the horizon');
        assert.ok(uniforms.uFogColor.value.r < 0.15, 'night fog stays dark');
      }
    }
    assert.deepEqual(frames[0], frames[1], 'cold and warm tile cache must not change first-frame lighting');
  }
});

test('browsing a declared hour stages it while a flight is held, and applies immediately otherwise', () => {
  const packState = {
    scenarios: [{ packId: 'pacific/scenario/night', timeOfDay: 0.5 }],
    defaultScenario: { packId: 'pacific/scenario/day', timeOfDay: 10.5 },
    pack: { timeOfDay: null },
    addonPack: null,
  };
  const makeSim = gameFlow => Object.assign(Object.create(SimulatorClass.prototype), {
    activePackState: packState,
    lobby: { packScenarioId: null, preset: 'runway', mapPlan: null, airport: 'coastal', aircraft: 'F6F' },
    gameFlow,
    sky: { timeOfDay: 10.5, setTimeOfDay(hours) { this.timeOfDay = hours; } },
    water: { syncWithAtmosphere() {} },
    deviceTimeOfDay: false,
    theaterLobby: { render() {} },
  });

  const held = new GameFlowController();
  held.enterFlight();
  held.returnToLobby(true);
  assert.equal(held.canResumeFromLobby(), true);
  const heldSim = makeSim(held);
  SimulatorClass.prototype.selectPackScenario.call(heldSim, 'pacific/scenario/night');
  assert.equal(heldSim.sky.timeOfDay, 10.5, 'a held sortie keeps its sky while browsing');
  assert.equal(heldSim.pendingPackTimeOfDay, 0.5);

  const freshSim = makeSim(new GameFlowController());
  SimulatorClass.prototype.selectPackScenario.call(freshSim, 'pacific/scenario/night');
  assert.equal(freshSim.sky.timeOfDay, 0.5);
  assert.equal(freshSim.pendingPackTimeOfDay, null);
});

test('selecting an exclusive-pack scenario keeps the lobby airport aligned with the active scene', () => {
  const sim = Object.assign(Object.create(SimulatorClass.prototype), {
    activePackState: {
      mode: 'exclusive',
      scenarios: [{ packId: 'pacific/scenario/cv6-long-final', timeOfDay: null }],
      addonPack: null,
    },
    lobby: { packScenarioId: null, preset: 'runway', mapPlan: null, airport: 'incheon', aircraft: 'F6F' },
    activeAirport: 'coastal',
    gameFlow: new GameFlowController(),
    sky: { timeOfDay: 10.5, setTimeOfDay(hours) { this.timeOfDay = hours; } },
    water: { syncWithAtmosphere() {} },
    theaterLobby: { render() {} },
  });

  SimulatorClass.prototype.selectPackScenario.call(sim, 'pacific/scenario/cv6-long-final');

  assert.equal(sim.lobby.airport, 'coastal', 'selecting a pack sortie must not queue a region rebuild');
  assert.equal(sim.lobby.preset, 'runway');
});

test('starting an exclusive-pack sortie does not queue a built-in airport rebuild', async () => {
  const starts = [];
  const sim = Object.assign(Object.create(SimulatorClass.prototype), {
    activePackState: { mode: 'exclusive' },
    activeAirport: 'coastal', currentAircraftId: 'F6F',
    lobby: { airport: 'incheon', aircraft: 'F6F', preset: 'cruise', mapPlan: null },
    multiplayer: null, startingFlight: false, airportLoading: false,
    lobbyCameraModal: { close() {} }, replayDirector: { stop() {} },
    applyPendingScene() { starts.push('rebuild'); },
    startFlight() { starts.push('start'); },
  });

  await SimulatorClass.prototype.fly.call(sim);

  assert.deepEqual(starts, ['start']);
  assert.equal(sim.lobby.airport, 'coastal');
});

test('an exclusive pack rejects a built-in airport switch while its world is mounted', async () => {
  const sim = Object.assign(Object.create(SimulatorClass.prototype), {
    activePackState: { mode: 'exclusive' },
    activeAirport: 'coastal',
    multiplayer: null,
    pilotArena: { active: false },
    renderDiagnosticsPanel: { close() {} },
    lobby: { airport: 'incheon', preset: 'cruise' },
    setPreset() { throw new Error('pack scene was rebuilt'); },
  });

  const SpawnerHost = class extends SimulatorClass {};
  installPresetSpawner(SpawnerHost);
  await SpawnerHost.prototype.setAirport.call(sim, 'incheon');

  assert.equal(sim.activeAirport, 'coastal', 'the projected pack world stays mounted');
  assert.equal(sim.lobby.airport, 'incheon');
});

test('switching to device time refreshes the demo restore snapshot', () => {
  const sim = Object.assign(Object.create(SimulatorClass.prototype), {
    sky: { timeOfDay: 9, setTimeOfDay(hours) { this.timeOfDay = hours; } },
    water: { syncWithAtmosphere() {} },
    foliage: null,
    multiplayer: null,
    demoDirector: {
      isActive: true,
      resolvedTime: { hours: 9, device: false },
      clearUserTimeOfDayChange() {},
    },
    showTimeOfDayNotice() {},
  });

  SimulatorClass.prototype.useDeviceTimeOfDay.call(sim);

  assert.deepEqual(sim.demoDirector.resolvedTime, { hours: sim.sky.timeOfDay, device: true });
  assert.equal(sim.deviceTimeOfDay, true);
});

test('returning to Base restores the latest time, including a pack-internal user choice', () => {
  for (const userChanged of [false, true]) {
    const sim = Object.assign(Object.create(SimulatorClass.prototype), {
      sky: { timeOfDay: 12, setTimeOfDay(hours) { this.timeOfDay = hours; } },
      water: { syncWithAtmosphere() {} },
      foliage: null,
      deviceTimeOfDay: true,
      activeAirport: 'coastal',
      addonAircraftDescriptors: new Map(),
      lobby: { aircraft: 'F6F', airport: 'coastal', preset: 'runway', packScenarioId: null, mapPlan: null },
      gameFlow: new GameFlowController(),
      demoDirector: { isActive: false, waitingForTerrain: false, userTimeOfDayOverridden: true },
      theaterLobby: { render() {} },
      lobbyScreen: { refresh() {} },
      setCustomWorldOrigin() {},
      syncRegionVisuals() {},
      ensureKernel() { return null; },
    });

    sim.stagePackTimeOfDay(0.5);
    if (userChanged) sim.prePackTime = { hours: 14, device: false };
    SimulatorClass.prototype._commitPackMode.call(sim,
      { mode: 'base', addonPack: null, aircraftDescriptors: new Map(), hud: { preset: 'default' } },
      { mode: 'exclusive' });

    assert.equal(sim.sky.timeOfDay, userChanged ? 14 : 12);
    assert.equal(sim.deviceTimeOfDay, userChanged ? false : true);
    assert.equal(sim.prePackTime, null);
  }
});

test('pack-internal user time survives a later declared scenario hour', () => {
  const sim = Object.assign(Object.create(SimulatorClass.prototype), {
    sky: { timeOfDay: 12, setTimeOfDay(hours) { this.timeOfDay = hours; } },
    water: { syncWithAtmosphere() {} },
    foliage: null,
    camera: { position: null },
    multiplayer: null,
    deviceTimeOfDay: true,
    activeAirport: 'coastal',
    addonAircraftDescriptors: new Map(),
    lobby: { aircraft: 'F6F', airport: 'coastal', preset: 'runway', packScenarioId: null, mapPlan: null },
    gameFlow: new GameFlowController(),
    demoDirector: { isActive: false, waitingForTerrain: false, onUserTimeOfDayChange() {} },
    theaterLobby: { render() {} },
    lobbyScreen: { refresh() {} },
    setCustomWorldOrigin() {},
    syncRegionVisuals() {},
    showTimeOfDayNotice() {},
    ensureKernel() { return null; },
  });

  sim.stagePackTimeOfDay(10.5);
  SimulatorClass.prototype.setTimeOfDay.call(sim, 14);
  sim.stagePackTimeOfDay(0.5);
  SimulatorClass.prototype._commitPackMode.call(sim,
    { mode: 'base', addonPack: null, aircraftDescriptors: new Map(), hud: { preset: 'default' } },
    { mode: 'exclusive' });

  assert.equal(sim.sky.timeOfDay, 14);
  assert.equal(sim.deviceTimeOfDay, false);
});

test('explicit time changes discard a staged pack hour', () => {
  const makeSim = () => Object.assign(Object.create(SimulatorClass.prototype), {
    sky: { timeOfDay: 10.5, setTimeOfDay(hours) { this.timeOfDay = hours; } },
    water: { syncWithAtmosphere() {} },
    foliage: null,
    camera: { position: null },
    multiplayer: null,
    deviceTimeOfDay: false,
    pendingPackTimeOfDay: 0.5,
    demoDirector: { clearUserTimeOfDayChange() {}, onUserTimeOfDayChange() {} },
    showTimeOfDayNotice() {},
  });

  const chosen = makeSim();
  SimulatorClass.prototype.setTimeOfDay.call(chosen, 14);
  assert.equal(chosen.pendingPackTimeOfDay, null);
  assert.equal(chosen.sky.timeOfDay, 14);

  const device = makeSim();
  SimulatorClass.prototype.useDeviceTimeOfDay.call(device);
  assert.equal(device.pendingPackTimeOfDay, null);
});

test('declared pack time invalidates a stale demo restore snapshot', () => {
  const sim = Object.assign(Object.create(SimulatorClass.prototype), {
    sky: { timeOfDay: 12, setTimeOfDay(hours) { this.timeOfDay = hours; } },
    water: { syncWithAtmosphere() {} },
    deviceTimeOfDay: true,
    demoDirector: { resolvedTime: { hours: 12, device: true } },
  });

  sim.stagePackTimeOfDay(0.5);

  assert.equal(sim.sky.timeOfDay, 0.5);
  assert.equal(sim.demoDirector.resolvedTime, null);
});

test('pack entry from a live demo preserves the pre-demo snapshot', () => {
  const sim = Object.assign(Object.create(SimulatorClass.prototype), {
    sky: { timeOfDay: 6.5, setTimeOfDay(hours) { this.timeOfDay = hours; } },
    water: { syncWithAtmosphere() {} },
    deviceTimeOfDay: false,
    demoDirector: { userTimeOfDayOverridden: false, resolvedTime: { hours: 12, device: true } },
  });

  sim.stagePackTimeOfDay(0.5);

  assert.deepEqual(sim.prePackTime, { hours: 12, device: true });
});
