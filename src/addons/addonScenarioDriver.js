import { Euler, Quaternion, Vector3 } from 'three';
import { CameraSystem } from '../cameras/CameraSystem.js';
import { FLOW } from '../ui/GameFlowController.js';
import { SquadronSpectator } from '../ui/SquadronSpectator.js';
import { hideMissionDialogue, showMissionDialogue, updateMissionDialogue } from '../ui/missionDialogue.js';
import { localToWgs84 } from '../geospatial/TileCoordinateSystem.js';
import { getLanguage, t } from '../i18n/index.js';
import { createDeclarativeFlightUiPanel } from '../ui/addonFlightUiRenderer.js';
import { createScenarioFlightUiController, loadScenarioFlightUiController } from './ScenarioFlightUiController.js';
import { createCarrierTrapState, effectiveCarrierTrapLimits, updateCarrierTrap } from '../arena/carrierTrap.js';
import { installVesselDeckSurface, clearVesselDeckSurface } from '../arena/missionAdapterApi.js';
import { pinnedAddonVesselList } from './addonCatalogBrowser.js';
import { createScenarioEffects } from './scenarioEffects.js';
import { createScenarioAudio } from './scenarioAudio.js';
import { createScenarioEntities } from './scenarioEntities.js';
import { AddonScenarioRunner } from './ScenarioRunner.js';
import { installScenarioEncounter, scenarioCombatObservation } from './scenarioEncounter.js';
import { prepareFormationPilotPrograms } from './runtime/formationPilotProgram.js';
import { createAddonBehaviorWorkerPool } from './runtime/addonBehaviorWorker.js';
import {
  SCRIPT_STEP_HZ,
  buildScriptObservation,
  createScenarioScriptHost,
  loadScenarioScript,
} from './scenarioScripts.js';

/** Translate an add-on descriptor and its objective events into simulator actions. */
export function createAddonScenarioDriver(sim, {
  loadUiController = loadScenarioFlightUiController,
  loadScript = loadScenarioScript,
  createEntities = createScenarioEntities,
  preparePilots = prepareFormationPilotPrograms,
} = {}) {
  sim.addonScenarioRunner = new AddonScenarioRunner();
  let pilotLoad = null;
  let uiController = null;
  let uiControllerSeq = 0;
  let uiControllerAbort = null;
  let staticUiPanels = [];
  let scenarioElapsedSec = 0;
  let uiStartSimTime = 0;
  let scriptHosts = [];
  let scriptPool = null;
  let scriptEntities = null;
  let scriptEffects = null;
  let scriptAudio = null;
  let scriptAbort = null;
  let scriptSeq = 0;
  let scriptNextStepSec = 0;
  let raidSiren = { count: 0, nextSec: 0, elapsed: 0 };

  function resetScripts() {
    scriptSeq += 1;
    raidSiren = { count: 0, nextSec: 0, elapsed: 0 };
    scriptAbort?.abort();
    scriptAbort = null;
    for (const entry of scriptHosts) {
      entry.host.dispose();
      sim.flightUi?.setPanels?.(entry.owner);
      entry.panel?.dispose?.();
    }
    scriptAudio?.dispose();
    scriptAudio = null;
    scriptEffects?.dispose();
    scriptEffects = null;
    scriptEntities?.dispose();
    scriptEntities = null;
    scriptPool?.dispose();
    scriptPool = null;
    scriptHosts = [];
    scriptNextStepSec = 0;
  }

  /** Tier-0 scripts are skipped in ranked/certified modes. */
  function startScripts(scenarioDescriptor) {
    resetScripts();
    const descriptors = scenarioDescriptor?.scripts;
    if (!Array.isArray(descriptors) || descriptors.length === 0 || sim.rankedMode === true) return;
    if (sim.scene && descriptors.some(script => script.capabilities.includes('entities.spawn'))) {
      // The approach can show eight D3As alongside the battery and payload visuals,
      // and carriers like CV-6 declare 44 AA mounts.
      const raidApproach = sim.missileCombat?.raid?.rules.approachTurns;
      const antiAirCount = (sim.addonVessels?.vessels ?? []).reduce((sum, v) => sum + (v.antiAir?.length ?? 0), 0);
      const needed = antiAirCount + (raidApproach ? 12 : 0);
      scriptEntities = createEntities(
        sim.scene,
        needed > 0
          ? { maxPending: Math.max(12, needed), maxActive: Math.max(16, needed), maxSpawns: Math.max(64, needed + 32) }
          : undefined,
      );
    }
    if (sim.scene && descriptors.some(script => script.capabilities.includes('fx.emit'))) {
      scriptEffects = createScenarioEffects(sim.scene);
    }
    if (sim.audio && descriptors.some(script => script.capabilities.includes('audio.playSound'))) {
      scriptAudio = createScenarioAudio(sim.audio, () => sim.camera);
    }
    const pool = scriptPool = createAddonBehaviorWorkerPool();
    const seq = scriptSeq;
    const abort = new AbortController();
    scriptAbort = abort;
    descriptors.forEach((descriptor, index) => {
      void (async () => {
        try {
          const module = await loadScript(descriptor, { signal: abort.signal, createWorker: pool.openPort });
          if (abort.signal.aborted || seq !== scriptSeq) { module.dispose?.(); return; }
          const entry = { owner: `addon-script:${descriptor.id}`, capabilities: descriptor.capabilities, panel: null, host: null };
          entry.host = createScenarioScriptHost(module, descriptor, {
            seed: index + 1,
            onDisabled: () => {
              scriptEntities?.removeOwner(entry.owner);
              scriptEffects?.removeOwner(entry.owner);
              scriptAudio?.removeOwner(entry.owner);
            },
            onCommand: command => {
              if (command.entities) scriptEntities?.apply(entry.owner, descriptor.entityAssets, command.entities);
              for (const effect of command.fx ?? []) scriptEffects?.emit(entry.owner, effect);
              if (sim.gameFlow?.state === FLOW.FLIGHT && !sim.replayDirector?.active) {
                for (const sound of command.sounds ?? []) scriptAudio?.play(entry.owner, sound);
              }
              if (!command.panel) return;
              if (sim.squadronSpectator) {
                sim.squadronSpectator.setActions?.((command.panel.actions ?? []).map(action => ({
                  text: typeof action.label === 'string' ? action.label : action.label?.en ?? action.id,
                  disabled: Boolean(action.disabled),
                  action: action.capability,
                })));
                return;
              }
              if (entry.panel) {
                entry.panel.update(command.panel);
              } else {
                entry.panel = createDeclarativeFlightUiPanel({
                  id: entry.owner, ...command.panel, priority: 0,
                }, { flightUi: sim.flightUi, onAction: action => sim.executeAddonUiCapability?.(action.capability) });
                sim.flightUi?.setPanels?.(entry.owner, [entry.panel.panelDescriptor]);
              }
            },
          });
          if (abort.signal.aborted || seq !== scriptSeq) { entry.host.dispose(); return; }
          scriptHosts.push(entry);
        } catch {
          /* a failed script never affects the flight */
        }
      })();
    });
  }

  function stepScripts() {
    if (scriptHosts.length === 0 || scenarioElapsedSec < scriptNextStepSec) return;
    scriptNextStepSec = scenarioElapsedSec + 1 / SCRIPT_STEP_HZ;
    const tick = Math.max(0, Math.round(scenarioElapsedSec * 120));
    const status = sim.addonScenarioRunner?.getState?.()?.status ?? 'active';
    for (const entry of scriptHosts) {
      if (!entry.host.isActive()) continue;
      void entry.host.step(tick, buildScriptObservation(sim, entry.capabilities, {
        tick, elapsedSec: scenarioElapsedSec, status,
      }));
    }
  }

  function resetUi() {
    uiControllerSeq += 1;
    uiControllerAbort?.abort();
    uiControllerAbort = null;
    uiController?.dispose?.();
    uiController = null;
    for (const panel of staticUiPanels) panel.dispose?.();
    staticUiPanels = [];
    return uiControllerSeq;
  }

  function buildUiObservation(scenarioDescriptor) {
    const locale = getLanguage();
    if (sim.squadronSpectator) {
      return sim.squadronSpectator.getObservation(locale);
    }
    const runnerState = sim.addonScenarioRunner?.getState?.() ?? null;
    return {
      locale,
      scenarioId: scenarioDescriptor?.id ?? null,
      scenarioTitle: scenarioDescriptor?.title ?? scenarioDescriptor?.id ?? '',
      status: runnerState?.status ?? 'active',
      elapsedSec: Math.floor(runnerState?.elapsedSec ?? 0),
    };
  }

  function syncUi(force = false) {
    if (!uiController?.isActive?.()) return;
    const scenarioDescriptor = sim.addonScenarioRunner?.scenario ?? null;
    const hasDogfightTargets = Boolean(sim.missileCombat?.targets?.some(target => target.dogfight));
    let tick;
    if (hasDogfightTargets && Number.isSafeInteger(sim.missileCombat?.dogfightTick)) {
      tick = sim.missileCombat.dogfightTick;
    } else {
      const clockSec = scenarioElapsedSec > 0
        ? scenarioElapsedSec
        : (Number.isFinite(sim.addonScenarioRunner?.elapsedSec) && sim.addonScenarioRunner.elapsedSec > 0
          ? sim.addonScenarioRunner.elapsedSec
          : Math.max(0, (sim.totalSimTime ?? 0) - uiStartSimTime));
      tick = Math.max(0, Math.round(clockSec * 120));
    }
    uiController.maybeStep(tick, buildUiObservation(scenarioDescriptor), { force });
  }

  function missionPrimaryAction(scenarioDescriptor) {
    if (!scenarioDescriptor?.recovery) return null;
    return {
      labelKey: 'spectator.action.takeControl',
      banner: true,
      enabled: () => Boolean(
        (sim.pilotArena?.active || sim.pilotArena?.preparing)
        && sim.pilotArena?.record?.pilotKind !== 'human',
      ),
      onInvoke: () => sim.takeControlOfPilotArena?.(),
    };
  }

  function showScenarioBanner(scenarioDescriptor) {
    sim.demoDirector.preferredPosition = 'top-center';
    showMissionDialogue(sim.demoDirector ?? {}, {
      title: scenarioDescriptor.title ?? scenarioDescriptor.id,
      description: scenarioDescriptor.briefing ?? '',
      primaryAction: missionPrimaryAction(scenarioDescriptor),
    });
  }

  function showFallbackBanner(scenarioDescriptor) {
    sim.squadronSpectator?.enableDefaultControlsPanel?.();
    if (!sim.squadronSpectator && sim.addonScenarioRunner?.scenario === scenarioDescriptor) {
      showScenarioBanner(scenarioDescriptor);
    }
  }

  async function startUiController(scenarioDescriptor, uiSeq) {
    const descriptor = scenarioDescriptor?.uiController;
    if (!descriptor) return;
    uiControllerAbort?.abort();
    const abortController = new AbortController();
    uiControllerAbort = abortController;
    try {
      const module = await loadUiController(descriptor, {
        signal: abortController.signal,
      });
      if (abortController.signal.aborted || uiSeq !== uiControllerSeq
        || sim.addonScenarioRunner?.scenario !== scenarioDescriptor) {
        return;
      }
      const controller = createScenarioFlightUiController(module, descriptor, {
        flightUi: sim.flightUi,
        onCapabilityAction: capability => sim.executeAddonUiCapability?.(capability),
        onFallback: () => {
          if (uiSeq !== uiControllerSeq) return;
          uiController = null;
          showFallbackBanner(scenarioDescriptor);
        },
      });
      if (abortController.signal.aborted || uiSeq !== uiControllerSeq
        || sim.addonScenarioRunner?.scenario !== scenarioDescriptor) {
        controller.dispose();
        return;
      }
      uiController = controller;
      syncUi(true);
    } catch {
      if (abortController.signal.aborted || uiSeq !== uiControllerSeq) return;
      showFallbackBanner(scenarioDescriptor);
    }
  }

  function start(_session, scenarioDescriptor) {
    const formations = scenarioDescriptor.formations ?? [];
    if (!formations.some(formation => formation.pilotProgram)) return startReady(scenarioDescriptor);
    const controller = new AbortController();
    pilotLoad = controller;
    return preparePilots(formations, controller.signal).then(programs => {
      if (!controller.signal.aborted) return startReady(scenarioDescriptor, programs);
    }, error => {
      if (!controller.signal.aborted) {
        controller.abort();
        throw error;
      }
    }).finally(() => {
      if (pilotLoad === controller) pilotLoad = null;
    });
  }

  function startReady(scenarioDescriptor, programs) {
    const uiSeq = resetUi();
    scenarioElapsedSec = 0;
    uiStartSimTime = Number.isFinite(sim.totalSimTime) ? sim.totalSimTime : 0;
    sim.playerFaction = 'friendly';
    sim.playerDamage = 0;

    const playableIds = new Set((sim.activePackState?.playableAircrafts ?? []).map(item => item.id));
    const keepPlayerChoice = playableIds.has(sim.currentAircraftId);
    if (!keepPlayerChoice && scenarioDescriptor.aircraftId && sim.currentAircraftId !== scenarioDescriptor.aircraftId
      && sim.addonAircraftDescriptors?.has(scenarioDescriptor.aircraftId)) {
      sim.setAircraft?.(scenarioDescriptor.aircraftId);
    }
    const origin = sim.world?.customOrigin ?? sim.world?.activeOrigin ?? sim.world?.origin ?? null;
    const raidObjective = installScenarioEncounter(scenarioDescriptor, {
      combat: sim.missileCombat,
      vessels: sim.addonVessels,
      vesselDescriptors: pinnedAddonVesselList(sim.pinnedAddonPack),
      origin,
      programs,
    });
    const trapObjective = Array.isArray(scenarioDescriptor?.objectives)
      ? scenarioDescriptor.objectives.find(objective => objective?.type === 'land-on-vessel') : null;
    clearVesselDeckSurface(sim, sim._scenarioDeckProvider);
    sim._scenarioDeckProvider = null;
    if ((trapObjective || raidObjective) && sim.addonVessels) {
      sim._scenarioDeckProvider = installVesselDeckSurface(sim, sim.addonVessels);
    }
    sim._carrierTrapState = trapObjective ? createCarrierTrapState(sim.tickCount ?? 0) : null;
    sim._carrierTrapLimits = trapObjective ? effectiveCarrierTrapLimits(trapObjective.carrierTrap ?? {}) : null;
    sim._carrierTrapResult = null;
    const state = sim.addonScenarioRunner.start(scenarioDescriptor);
    startScripts(scenarioDescriptor);

    const hasUiController = Boolean(scenarioDescriptor.uiController);
    const suppressDefaultUi = hasUiController
      ? scenarioDescriptor.uiController.replaceDefaultUi !== false
      : Boolean(Array.isArray(scenarioDescriptor.flightUi)
        && scenarioDescriptor.flightUi.some(panel => panel?.replaceDefaultUi === true));

    const addonPanels = Array.isArray(scenarioDescriptor.flightUi)
      ? scenarioDescriptor.flightUi.map(panel => {
        if (!panel || typeof panel !== 'object') return panel;
        const boundedPriority = Math.max(-500, Math.min(499, panel.priority ?? 0));
        const needsDeclarative = panel.foldable === true
          || (Array.isArray(panel.actions) && panel.actions.length > 0)
          || typeof panel.title === 'object'
          || typeof panel.text === 'object';
        if (!needsDeclarative) return { ...panel, priority: boundedPriority };
        const wrapped = createDeclarativeFlightUiPanel({
          ...panel,
          priority: panel.replaceDefaultUi === true ? 500 : boundedPriority,
        }, {
          flightUi: sim.flightUi,
          initialFolded: panel.foldedDefault === true,
          onAction: action => sim.executeAddonUiCapability?.(action.capability),
        });
        staticUiPanels.push(wrapped);
        return wrapped.panelDescriptor;
      })
      : scenarioDescriptor.flightUi;
    sim.flightUi?.setPanels('addon-scenario', addonPanels);
    if (scenarioDescriptor.spectator) {
      sim.squadronSpectator?.dispose();
      const raid = sim.missileCombat?.raid;
      const raidLabelPrefix = raid?.rules?.attackerLabel ?? raid?.rules?.attackerAircraftId ?? 'Raider';
      const raidScriptId = raid?.rules?.scriptId ?? scenarioDescriptor.scripts?.[0]?.id ?? null;
      const raidViews = raid?.rules.approachTurns ? raid.attackers.map(attacker => ({
        kind: 'raid-aircraft',
        attacker,
        label: attacker.label ?? `${raidLabelPrefix} ${attacker.index + 1}`,
      })) : [];
      const configuredViews = (scenarioDescriptor.spectatorViews ?? []).filter(view => !raidViews.some(raidView =>
        view.kind === 'script-entity' && (!raidScriptId || view.scriptId === raidScriptId) && view.entityId === raidView.attacker.id));
      const viewpoints = [...raidViews, ...configuredViews].map(view => ({
        view,
        callsign: view.label,
        viewOnly: true,
        ...(view.kind === 'raid-aircraft' && {
          aircraftId: view.attacker.aircraftId ?? raid?.rules?.attackerAircraftId ?? null,
          faction: view.attacker.faction ?? raid?.rules?.attackerFaction ?? 'hostile',
        }),
        fixedView: view.kind === 'vessel',
        alive: false,
        position: new Vector3(),
        quaternion: new Quaternion(),
      }));
      const orientation = new Euler(0, 0, 0, 'YXZ');
      sim.squadronSpectator = new SquadronSpectator(sim, scenarioDescriptor, {
        getViewpoints: () => viewpoints.filter(target => {
          const { view } = target;
          if (view.kind === 'script-entity') {
            const anchor = scriptEntities?.getAnchor?.(`addon-script:${view.scriptId}`, view.entityId);
            target.alive = Boolean(anchor);
            if (anchor) {
              target.position.copy(anchor.position);
              target.quaternion.copy(anchor.quaternion);
            }
          } else if (view.kind === 'raid-aircraft') {
            const anchor = raidScriptId ? scriptEntities?.getAnchor?.(`addon-script:${raidScriptId}`, view.attacker.id) : null;
            const vessel = sim.addonVessels?.vessels?.find(item => item.id === raid.rules.vesselId);
            if (anchor) {
              target.position.copy(anchor.position);
              target.quaternion.copy(anchor.quaternion);
              target.alive = true;
            } else if (vessel) {
              const { x, y, z, headingDeg } = raid.attackerDisplayPose(view.attacker, vessel);
              target.position.set(x, y, z);
              target.quaternion.setFromEuler(orientation.set(0, -headingDeg * Math.PI / 180, 0));
              target.alive = true;
            }
          } else {
            const vessel = sim.addonVessels?.vessels?.find(item => item.id === view.vesselId);
            target.alive = Boolean(vessel);
            if (vessel) {
              const [localX, height, localZ] = view.offset;
              const { x, z } = vessel.localToWorldXZ(localX, localZ);
              target.position.set(x, vessel.position.y + height, z);
              orientation.set((view.pitchDeg ?? 0) * Math.PI / 180, -vessel.headingDeg * Math.PI / 180, 0);
              target.quaternion.setFromEuler(orientation);
            }
          }
          return target.alive;
        }),
        mountControlsPanel: !suppressDefaultUi,
        onTakeControl: () => sim.takeControlOfSpectatedAircraft?.(),
        onAction: action => sim.executeAddonUiCapability?.(action.capability),
      });
      sim.aircraft.group.visible = false;
      sim.cameraSystem.setMode(CameraSystem.MODES.CHASE, true);
      sim.inputCoordinator.updateInputBlocked(sim);
      if (hasUiController) void startUiController(scenarioDescriptor, uiSeq);
      return state;
    }
    if (hasUiController) void startUiController(scenarioDescriptor, uiSeq);
    if (!suppressDefaultUi) {
      showScenarioBanner(scenarioDescriptor);
    }
    return state;
  }

  function stop() {
    pilotLoad?.abort();
    pilotLoad = null;
    resetUi();
    resetScripts();
    scenarioElapsedSec = 0;
    sim.playerFaction = 'friendly';
    sim.playerDamage = 0;
    if (sim.squadronSpectator) {
      sim.squadronSpectator.dispose();
      sim.squadronSpectator = null;
      sim.aircraft.group.visible = !sim.isCrashed;
      sim.inputCoordinator.updateInputBlocked(sim);
    }
    if (sim.pilotArena?.record?.manifest?.type === 'carrier-landing') sim.pilotArena.stop('scenario-ended');
    sim.addonScenarioRunner?.stop?.();
    sim.flightUi?.setPanels('addon-scenario');
    clearVesselDeckSurface(sim, sim._scenarioDeckProvider);
    sim._scenarioDeckProvider = null;
    sim._carrierTrapObjectiveId = null;
    sim._carrierTrapState = null;
    sim._carrierTrapLimits = null;
    sim._carrierTrapResult = null;
    sim.addonVessels?.clear?.();
    sim.missileCombat?.reset?.();
    hideMissionDialogue(sim.demoDirector ?? {});
    sim.flightUi?.setPanels('mission-banner');
  }

  function update(dt, missionTrapResult) {
    const advancing = sim.gameFlow?.state === FLOW.FLIGHT && Number.isFinite(dt) && dt > 0;
    scriptAudio?.update(advancing && !sim.replayDirector?.active ? dt : 0);
    if (advancing) {
      scenarioElapsedSec += dt;
      scriptEntities?.update(dt);
      scriptEffects?.update(dt);
      stepScripts();
    }
    if (missionTrapResult === undefined && sim.addonVessels?.missionOwned
      && sim.addonScenarioRunner?.scenario?.recovery) return;
    if (!sim.addonScenarioRunner?.active || sim.gameFlow?.state !== FLOW.FLIGHT) return;
    if (sim.squadronSpectator) {
      sim.addonScenarioRunner.update(dt, {
        raid: sim.missileCombat?.raid,
        combat: scenarioCombatObservation(sim.missileCombat),
      });
      return;
    }
    const origin = sim.world?.customOrigin ?? sim.world?.activeOrigin ?? sim.world?.origin ?? null;
    let latitude = null;
    let longitude = null;
    if (origin && Number.isFinite(origin.latitude) && Number.isFinite(origin.longitude) && sim.position) {
      ({ latitude, longitude } = localToWgs84(sim.position.x, sim.position.z, origin));
    }
    const currentObjective = sim.addonScenarioRunner.currentObjective;
    const targetId = currentObjective?.type === 'land-on-vessel' ? currentObjective.vesselId : null;
    if (sim._carrierTrapObjectiveId !== currentObjective?.id) {
      sim._carrierTrapObjectiveId = currentObjective?.id ?? null;
      sim._carrierTrapState = targetId ? createCarrierTrapState(sim.tickCount ?? 0) : null;
      sim._carrierTrapLimits = targetId ? effectiveCarrierTrapLimits(currentObjective.carrierTrap ?? {}) : null;
      sim._carrierTrapResult = null;
    }
    let carrierTrapResult = missionTrapResult ?? null;
    if (missionTrapResult === undefined && sim._carrierTrapState && sim._carrierTrapLimits && sim.addonVessels && sim.position) {
      const deck = sim.addonVessels.deckSurfaceAt(sim.position.x, sim.position.z);
      const vessel = (deck?.vesselId && sim.addonVessels.vessels.find(item => item.id === deck.vesselId))
        || (targetId && sim.addonVessels.vessels.find(item => item.id === targetId)) || null;
      const telemetry = sim.telemetry ?? {};
      const sinkRate = Math.max(0, -(sim.linearVelocity?.y ?? 0) + (deck?.deckVelocity?.y ?? 0));
      const deckVelocity = deck?.deckVelocity ?? { x: 0, y: 0, z: 0 };
      const relVx = (sim.linearVelocity?.x ?? NaN) - deckVelocity.x;
      const relVz = (sim.linearVelocity?.z ?? NaN) - deckVelocity.z;
      carrierTrapResult = updateCarrierTrap(sim._carrierTrapState, {
        tick: (sim.tickCount ?? 0) + 1,
        vesselId: deck?.vesselId ?? null,
        onDeck: Boolean(deck),
        inArrestorZone: Boolean(deck?.inArrestorZone),
        localX: deck?.localX ?? NaN,
        localZ: deck?.localZ ?? NaN,
        deckRelativeSpeedMps: Number.isFinite(relVx) && Number.isFinite(relVz) ? Math.hypot(relVx, relVz) : NaN,
        sinkRateMps: Number.isFinite(sinkRate) ? sinkRate : NaN,
        headingDeg: telemetry.headingDeg,
        deckHeadingDeg: vessel?.headingDeg ?? NaN,
        rollDeg: telemetry.rollDeg,
        grounded: Boolean(telemetry.onGround),
        crashed: Boolean(sim.isCrashed),
        damaged: Boolean((sim.gear?.structuralDamage ?? 0) > 0
          || (sim.gear?.bodyDamage && Object.values(sim.gear.bodyDamage).some(value => Number(value) > 0))),
        bodyContact: Boolean(telemetry.bodyContacts?.length || sim.missionPhysicsFrame?.gearResult?.bodyContacts?.length),
        forwardProgressM: Number.isFinite(deck?.localZ) && Number.isFinite(sim._carrierTrapState.touchdown?.localZ) ? Math.max(0, sim._carrierTrapState.touchdown.localZ - deck.localZ) : NaN,
      }, sim._carrierTrapLimits, sim._carrierTrapResult ?? {}) ?? sim._carrierTrapResult;
      sim._carrierTrapResult = carrierTrapResult;
    }
    const raid = sim.missileCombat?.raid;
    if (raid?.status === 'active' && sim.isCrashed) {
      raid.status = 'failed';
      raid.record('player-lost', 'player', raid.rules.vesselId, sim.playerFaction);
    }
    if (Number.isFinite(dt) && dt > 0 && sim.audio?.playRaidSiren) {
      raidSiren.elapsed += dt;
      if (raidSiren.count < 3 && raidSiren.elapsed >= raidSiren.nextSec) {
        const vessels = sim.addonVessels?.vessels ?? [];
        const targetVessel = (raid?.status === 'active'
          ? vessels.find(v => v.id === raid.rules?.vesselId)
          : null) ?? vessels.find(v => v.antiAir?.some(b => b?.lastBurst));
        if (targetVessel?.position) {
          const camPos = sim.camera?.position;
          const dist = camPos ? Math.hypot(
            targetVessel.position.x - camPos.x,
            (targetVessel.position.y + 35) - camPos.y,
            targetVessel.position.z - camPos.z,
          ) : 0;
          if (dist < 5000) {
            sim.audio.playRaidSiren(dist);
            raidSiren.count += 1;
            raidSiren.nextSec = raidSiren.elapsed + 12;
          }
        }
      }
    }
    const events = sim.addonScenarioRunner.update(dt, {
      latitude,
      longitude,
      altitudeM: sim.position?.y ?? 0,
      onGround: Boolean(sim.telemetry?.onGround),
      carrierTrapResult,
      groundSpeedMps: sim.linearVelocity?.length?.() ?? 0,
      airportId: sim.activeMapPlace?.code ?? sim.activeAirport ?? null,
      crashed: Boolean(sim.isCrashed),
      raid,
      combat: scenarioCombatObservation(sim.missileCombat),
    });
    for (const event of events) {
      const title = () => sim.addonScenarioRunner.scenario?.title ?? event.scenarioId ?? '';
      if (event.type === 'briefing') {
        const message = event.text ?? (event.textKey ? t(event.textKey) : null);
        if (message) {
          updateMissionDialogue(sim.demoDirector ?? {}, {
            title,
            description: message,
          });
        }
      } else if (event.type === 'complete') {
        showMissionDialogue(sim.demoDirector ?? {}, {
          badgeKey: 'mission.dialogue.complete',
          preservePrimaryAction: Boolean(sim.squadronSpectator),
          title,
          description: sim.missileCombat?.raid?.report() ?? t('mission.dialogue.complete.detail'),
        });
      } else if (event.type === 'fail') {
        showMissionDialogue(sim.demoDirector ?? {}, {
          badgeKey: 'mission.dialogue.failed',
          preservePrimaryAction: Boolean(sim.squadronSpectator),
          title,
          description: sim.missileCombat?.raid?.report() ?? t('mission.dialogue.failed.detail'),
        });
      }
    }
  }

  return { phase: 'after-combat', start, update, stop, syncUi, resetUi };
}
