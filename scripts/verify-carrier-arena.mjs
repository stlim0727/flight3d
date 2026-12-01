/** Browser/GPU smoke check for the Pacific War CV-6 carrier Arena demo.
 * Verifies pack activation, checksummed adapter loading, Arena start, WebGL2
 * rendering, F6F/CV-6 presence, HUD, and normal pilot commands. The seeded
 * headless integration test remains the proof of a successful trap.
 * FLIGHT3D_ADDON_PACK_DIR points at a sibling addon checkout.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withBrowserSession } from './lib/browserHarness.mjs';
import { assertHardwareDraw, drawProbe } from './verify-browser-gpu.mjs';

const addonDir = path.resolve(process.env.FLIGHT3D_ADDON_PACK_DIR ?? '../flight3d-pacific-war');
const catalog = JSON.parse(fs.readFileSync(path.join(addonDir, 'catalog.json'), 'utf8'));
const catalogUrl = 'https://raw.githubusercontent.com/stlim0727/flight3d-pacific-war/main/catalog.json';
const manifestByUrl = {};
for (const entry of catalog.addons) {
  const url = new URL(entry.url, catalogUrl).href;
  const relative = entry.url.startsWith('https:') ? new URL(url).pathname.split('/').slice(-5).join('/') : entry.url;
  const text = fs.readFileSync(path.join(addonDir, relative), 'utf8');
  assert.equal(crypto.createHash('sha256').update(text).digest('hex'), entry.sha256, entry.id);
  manifestByUrl[url] = text;
}
const scenarioEntry = catalog.addons.find(item => item.id === 'pacific/scenario/cv6-carrier-landing');
assert.ok(scenarioEntry, 'carrier scenario must be in the pack catalog');
const scenarioUrl = new URL(scenarioEntry.url, catalogUrl).href;
const scenario = JSON.parse(manifestByUrl[scenarioUrl]);
const moduleDescriptor = scenario.scenario.behavior ?? scenario.scenario.missionAdapter;
const modulePath = scenario.scenario.behavior ? 'src/approachLight.js' : 'src/carrierMissionAdapter.js';
const moduleSource = fs.readFileSync(path.join(addonDir, modulePath), 'utf8');
const moduleDigest = crypto.createHash('sha256').update(moduleSource).digest('hex');
assert.equal(moduleDescriptor.sha256, moduleDigest, 'module source changed without a manifest checksum update');

const artifacts = path.resolve(process.env.ARTIFACT_DIR ?? '.tmp/carrier-arena');
await withBrowserSession({ path: '/?pilotArena=1', width: 1440, height: 900 }, async ({
  evaluate, screenshot, gpuAngle, delay, exceptions,
}) => {
  let ready = false;
  for (let i = 0; i < 600 && !ready; i++) {
    ready = await evaluate(() => Boolean(window.simulator?.scene && window.simulator?.packController));
    if (!ready) await delay(200);
  }
  if (!ready) console.error('BOOT_EXCEPTIONS', JSON.stringify(exceptions, null, 2));
  assertHardwareDraw(await evaluate(drawProbe));

  const packState = await evaluate(async ({ catalog: injectedCatalog, manifestByUrl: injectedManifests, catalogUrl }) => {
    const sim = window.simulator;
    sim.clock.getDelta = () => 0;
    sim.packController.fetchImpl = async url => {
      const text = injectedManifests[url];
      if (text === undefined) throw new Error(`unexpected addon fetch: ${url}`);
      return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const result = await sim.packController.activateExclusivePack(injectedCatalog, {
      catalogUrl, persist: false, urlOverride: true,
    });
    if (!result.ok) throw new Error(`pack activation failed: ${result.error}`);
    const scenarioDescriptor = sim.pinnedAddonPack.scenarios.find(item =>
      (item.recovery ?? item.missionAdapter?.missionId) === 'carrier-landing-v1');
    sim.startAddonScenario(scenarioDescriptor);
    const vessel = sim.addonVessels.vessels[0];
    window.__carrierScenario = scenarioDescriptor ?? null;
    return {
      registeredAircraft: [...(sim.addonAircraftDescriptors?.keys() ?? [])],
      mission: scenarioDescriptor?.behavior ?? scenarioDescriptor?.missionAdapter ?? null,
      hud: !document.getElementById('hud-overlay').hidden,
      deckSurfaceHeight: sim.terrainProviderOverride?.getHeight(vessel.position.x, vessel.position.z) ?? null,
      deckExpectedHeight: vessel.position.y + vessel.descriptor.flightDeck.heightM,
    };
  }, { catalog, manifestByUrl, catalogUrl });
  assert.ok(packState.registeredAircraft.includes('f6f-hellcat'));
  assert.equal(packState.mission.sha256, moduleDigest);
  assert.equal(packState.hud, true);
  assert.ok(Math.abs(packState.deckSurfaceHeight - packState.deckExpectedHeight) < 0.01,
    `deck surface ${packState.deckSurfaceHeight} != ${packState.deckExpectedHeight}`);

  await evaluate(({ url, source }) => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => input === url
      ? Promise.resolve(new Response(source, { status: 200, headers: { 'content-type': 'text/javascript' } }))
      : original(input, init);
  }, { url: new URL(moduleDescriptor.url, scenarioUrl).href, source: moduleSource });

  const fullRun = process.env.FULL_CARRIER_RUN === '1';
  await evaluate(({ seed, playback }) => {
    const sim = window.simulator;
    sim.cameraSystem.setMode(1, true);
    return sim.startAddonScenarioMission(window.__carrierScenario, { seed, playback });
  }, { seed: 7, playback: fullRun ? 'fast' : 'realtime' });
  const targetTick = fullRun ? 12000 : 2200;
  const wallStart = Date.now();
  let status = 'running';
  let tick = 0;
  for (let i = 0; i < (fullRun ? 1200 : 300) && status === 'running' && tick < targetTick; i++) {
    ({ status, tick } = await evaluate(() => ({ status: window.simulator.pilotArena.record?.status ?? 'running',
      tick: window.simulator.pilotArena.record?.tick ?? 0 })));
    if (status === 'running' && tick < targetTick) await delay(100);
  }
  const wallMs = Date.now() - wallStart;
  const result = await evaluate(full => {
    const sim = window.simulator, record = sim.pilotArena.record;
    sim.renderScene?.();
    return {
      status: record?.status, reason: record?.reason, detail: record?.detail, result: record?.result,
      tick: record?.tick, aircraftId: record?.manifest?.aircraftId,
      vesselId: record?.manifest?.vesselId,
      briefingTuning: record?.briefing?.carrierPilot ?? null,
      pilotSourceHasTuning: /rampSinkFpm/.test(record?.source ?? ''),
      sensorSeed: record?.sensorSeed ?? null,
      noiseEnabled: record?.noiseEnabled ?? null,
      paced: Boolean(sim.pilotArena.paceTick),
      retryInputs: {
        environment: document.querySelector('[data-environment]')?.value ?? null,
        seed: document.querySelector('[data-seed]')?.value ?? null,
        playback: document.querySelector('[data-playback]')?.value ?? null,
      },
      observations: record?.observations?.length, commands: record?.commands?.length,
      vessels: sim.addonVessels.vessels.map(vessel => vessel.id),
      behaviorEvents: record?.behavior?.events ?? null,
      camera: sim.cameraSystem.mode,
      hudVisible: !document.getElementById('hud-overlay')?.hidden,
      tacticalHidden: document.getElementById('hud-tactical')?.hidden ?? null,
      tacticalText: document.getElementById('hud-tactical-content')?.textContent?.trim() ?? null,
      ias: sim.telemetry?.iasKnots,
      diagnostics: full ? {
        pose: sim.position.toArray(),
        local: sim.addonVessels.vessels[0]?.worldToLocalXZ(sim.position.x, sim.position.z) ?? null,
        lastObservation: record?.observations?.at(-1)?.observation ?? null,
        poses: (record?.poses ?? []).filter((_, index) => index % 80 === 0).map(pose => ({
          tick: pose.tick, ias: pose.iasKnots, position: pose.position,
        })),
        commands: (record?.commands ?? []).filter((_, index) => index % 40 === 0).map(item => ({
          tick: item.sampleTick, elevator: item.command?.elevator, throttle: item.command?.throttle,
        })),
      } : null,
    };
  }, fullRun);
  const shots = [await screenshot(path.join(artifacts, 'carrier-arena.png'))];
  let takeover = null;
  if (fullRun) {
    await evaluate(reason => window.simulator.pilotArena.stop(reason), 'browser-full');
  } else {
    takeover = await evaluate(() => {
      const sim = window.simulator;
      const starter = sim.pilotMissionStarter;
      const taken = starter.requestManualControl();
      return {
        taken,
        active: starter.runner.active,
        reason: starter.runner.record?.reason ?? null,
        controlsDisabled: sim.controls.aircraftControlsDisabled,
        inputBlocked: sim.controls.inputBlocked,
      };
    });
  }
  if (fullRun && result.status !== 'succeeded') console.error(JSON.stringify(result.diagnostics, null, 2));
  console.log(JSON.stringify({ gpuAngle, wallMs, result, takeover, shots }, null, 2));
  if (fullRun) {
    assert.equal(result.status, 'succeeded', `${result.reason}: ${result.detail ?? ''}`);
    assert.equal(result.reason, 'trapped');
    assert.equal(result.result?.vesselId, 'tf16-carrier-recovery');
  } else {
    assert.ok(['running', 'succeeded'].includes(result.status),
      `${result.reason ?? result.status}: ${result.detail ?? ''}`);
    assert.ok(result.tick >= 2200, `only reached tick ${result.tick}`);
    assert.ok(wallMs > 12000, `2200 ticks took only ${wallMs} ms wall time`);
  }
  if (scenario.scenario.behavior) {
    assert.ok(result.behaviorEvents?.some(event => event.state === 'green' || event.state === 'amber'));
    assert.ok(result.behaviorEvents.every(event => event.type !== 'failed'));
  }
  assert.equal(result.aircraftId, 'f6f-hellcat');
  assert.equal(result.vesselId, 'tf16-carrier-recovery');
  assert.equal(result.pilotSourceHasTuning, true);
  assert.equal(result.briefingTuning?.throttleBase, 0.28);
  assert.equal(result.briefingTuning?.rampSinkFpm, -300);
  assert.equal(result.sensorSeed, 7);
  assert.equal(result.noiseEnabled, false);
  assert.deepEqual(result.retryInputs, {
    environment: 'calm-debug-v1', seed: '7', playback: fullRun ? 'fast' : 'realtime',
  });
  assert.equal(result.paced, !fullRun);
  assert.ok(result.observations > 10 && result.commands > 10);
  assert.equal(result.camera, 1);
  assert.equal(result.vessels.length, 1);
  assert.equal(result.hudVisible, true);
  assert.equal(result.tacticalHidden, false);
  assert.match(result.tacticalText ?? '', /Trap on/);
  assert.ok(Number.isFinite(result.ias));
  if (takeover) {
    assert.equal(takeover.taken, true);
    assert.equal(takeover.active, false);
    assert.equal(takeover.reason, 'manual-takeover');
    assert.equal(takeover.controlsDisabled, false);
    assert.equal(takeover.inputBlocked, false);
  }
});
