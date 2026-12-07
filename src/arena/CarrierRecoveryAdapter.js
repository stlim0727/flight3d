import { loadApprovedAddonSource } from '../addons/runtime/loadApprovedAddonBehavior.js';
import { createAddonPilotHost } from '../pilot/AddonPilotHost.js';
/** Core-owned carrier recovery using a pinned scenario, aircraft, and deck. */
import { DECK_STATUS_BOARD_KIND, createCarrierVisualBehavior, loadCarrierVisualBehavior, mountCarrierVisualBehavior } from './CarrierVisualBehavior.js';
import { CARRIER_EFFECTS_KIND } from './carrierBehaviorProtocol.js';
import { createCarrierEffects, loadCarrierEffects, mountCarrierEffects } from './CarrierEffects.js';

const RAD = Math.PI / 180;
const KNOTS_TO_MPS = 0.514444;
const AXES = ['elevator', 'aileron', 'rudder', 'throttle', 'brakes'];
export const CARRIER_MISSION_ID = 'carrier-landing-v1';

const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const wrapDeg = value => ((value + 540) % 360) - 180;
const invalid = message => { throw new Error(`invalid-scenario: ${message}`); };

/** Create one adapter instance. The returned object implements the core mission
 * adapter contract; `createEvaluator` is consumed by MissionRunner.
 */
export function createCarrierRecoveryAdapter({ sim, options, core }) {
  if (!sim || !options || !core?.carrierTrap || !core?.geospatial?.wgs84ToLocal
    || !core?.physics?.solveTrim || !core?.physics?.setAttitude
    || typeof core?.installVesselDeckSurface !== 'function') {
    invalid('core mission adapter API');
  }
  if (options.missionId !== CARRIER_MISSION_ID) invalid('mission id');

  const scenario = options.scenarioDescriptor;
  const aircraftDescriptor = options.aircraftDescriptor;
  const vesselDescriptor = options.vesselDescriptor;
  const origin = options.origin;
  const signal = options.signal;
  const seed = Number.isSafeInteger(options.seed) ? options.seed : 1;
  const sensorSeed = Number.isSafeInteger(options.sensorSeed) ? options.sensorSeed : seed;
  const noise = options.noise ?? options.environmentProfile !== 'calm-debug-v1';
  if (!scenario?.start || !aircraftDescriptor?.id || !vesselDescriptor?.flightDeck
    || !Number.isFinite(origin?.latitude) || !Number.isFinite(origin?.longitude)) {
    invalid('addon descriptors or origin');
  }
  const profile = scenario.pilotProfile;
  if (!profile || profile.missionId !== CARRIER_MISSION_ID) invalid('carrier pilot profile');
  const objective = (scenario.objectives ?? []).find(item => item?.type === 'land-on-vessel');
  const placement = (scenario.vessels ?? []).find(item => item?.id === objective?.vesselId);
  const deck = vesselDescriptor.flightDeck;
  const arrestor = deck.arrestorZone;
  if (!objective || !placement || !Number.isFinite(deck.heightM) || !Number.isFinite(deck.lengthM)
    || !Number.isFinite(deck.widthM) || !Number.isFinite(arrestor?.minZ)
    || !Number.isFinite(arrestor?.maxZ) || arrestor.minZ >= arrestor.maxZ) {
    invalid('land-on-vessel deck placement');
  }

  const tuning = profile.carrierPilot ?? {};
  const config = {
    approachKnots: finite(profile.recommendedSpeeds?.approachKnots, 135),
    rampRangeM: finite(tuning.rampRangeM, 120),
    glideslopeDeg: finite(tuning.glideslopeDeg, 3.5),
    maxBankDeg: finite(tuning.maxBankDeg, 7),
    centerlineGain: finite(tuning.centerlineGain, 0.12),
    centerRateGain: finite(tuning.centerRateGain, 0.9),
    headingGain: finite(tuning.headingGain, 0.08),
    rolloutBrake: finite(tuning.rolloutBrake, 0.8),
  };
  const limits = core.carrierTrap.effectiveLimits(objective.carrierTrap ?? {});
  const checkAbort = () => { if (signal?.aborted) throw new Error('pilot-preparation-aborted'); };

  let recoveryPhase = 'approach';
  let lastBoardPhase = null;
  let lastEffectsPhase = null;
  let behavior = null;
  let behaviorRecord = null;
  let effects = null;
  let effectsRecord = null;
  let vessel = null;
  let manifest = null;
  let initialControls = null;
  let command = null;
  let acquired = false;
  let human = false;
  let savedFlags = null;
  let savedEnvironment = null;
  let deckProvider = null;
  let touchdownLocalZ = null;
  let vesselTick = 0;
  let ownedLayer = null;
  let previousMissionOwner = false;
  let previousAttitude = null;
  let previousAttitudeTick = null;
  let lastRates = { pitch: 0, roll: 0, yaw: 0 };

  function requireVessel() {
    vessel = sim.addonVessels?.vessels?.find(item => item.id === objective.vesselId) ?? null;
    if (!vessel) invalid(`vessel ${objective.vesselId} is not spawned`);
    return vessel;
  }
  /** Snapshot everything prepare() overrides so manual takeover inherits the
   *  pre-mission aircraft state instead of approach trim/configuration. */
  function captureEnvironment() {
    const wind = sim.aero?.windWorld;
    savedEnvironment = {
      pitchTrim: sim.controls.pitchTrim,
      aeroPitchTrim: sim.aero?.pitchTrim,
      throttle: sim.controls.throttle,
      elevator: sim.controls.elevator,
      aileron: sim.controls.aileron,
      rudder: sim.controls.rudder,
      brakes: sim.controls.brakes,
      mouseControl: sim.controls.mouseControl,
      parkingBrake: sim.controls.parkingBrake,
      gearState: sim.gear?.gearState,
      gearTarget: sim.gear?.targetGearState,
      flapIndex: sim.aero?.flapsIndex,
      spoilers: sim.aero?.spoilers,
      reverser: sim.engines?.reverserActive,
      windField: sim.windField,
      windTimeSeconds: sim.windTimeSeconds,
      windWorld: wind ? { x: wind.x, y: wind.y, z: wind.z } : null,
      missionPhysicsFrame: sim.missionPhysicsFrame,
    };
  }

  function restoreEnvironment({ trapped = false } = {}) {
    const saved = savedEnvironment;
    if (!saved) return;
    savedEnvironment = null;
    sim.engines?.setReverser?.(Boolean(saved.reverser), Boolean(saved.reverser));
    if (!trapped) {
      if (Number.isFinite(saved.flapIndex) && sim.aero) {
        sim.aero.setFlapPosition?.(saved.flapIndex);
        sim.aero.flapsIndex = saved.flapIndex;
      }
      if (Number.isFinite(saved.spoilers) && sim.aero) sim.aero.spoilers = saved.spoilers;
      if (Number.isFinite(saved.gearState) && sim.gear) sim.gear.gearState = saved.gearState;
      if (Number.isFinite(saved.gearTarget)) sim.gear?.setGearTarget?.(saved.gearTarget);
      if (Number.isFinite(saved.pitchTrim)) sim.controls.pitchTrim = saved.pitchTrim;
      if (Number.isFinite(saved.aeroPitchTrim) && sim.aero) sim.aero.pitchTrim = saved.aeroPitchTrim;
      if (Number.isFinite(saved.throttle)) {
        sim.controls.throttle = saved.throttle;
        sim.engines?.setThrottle?.(saved.throttle);
      }
      for (const axis of ['elevator', 'aileron', 'rudder', 'brakes']) {
        if (Number.isFinite(saved[axis])) sim.controls[axis] = saved[axis];
      }
      sim.controls.mouseControl = saved.mouseControl;
      sim.controls.setParkingBrake?.(Boolean(saved.parkingBrake));
    }
    sim.windField = saved.windField;
    sim.windTimeSeconds = saved.windTimeSeconds;
    if (saved.windWorld && sim.aero?.windWorld) {
      sim.aero.windWorld.set(saved.windWorld.x, saved.windWorld.y, saved.windWorld.z);
    }
    sim.missionPhysicsFrame = saved.missionPhysicsFrame;
  }

  /** Preserve the authored carrier-relative start while allowing the vessel to move. */
  function approachStart(instance) {
    const [startX, startZ] = core.geospatial.wgs84ToLocal(
      scenario.start.latitude, scenario.start.longitude, origin);
    const [placeX, placeZ] = core.geospatial.wgs84ToLocal(
      placement.start.latitude, placement.start.longitude, origin);
    const dx = startX - placeX;
    const dz = startZ - placeZ;
    const authoredHeading = finite(placement.start.headingDeg, instance.headingDeg) * RAD;
    const currentHeading = finite(instance.headingDeg, placement.start.headingDeg) * RAD;
    const localX = dx * Math.cos(authoredHeading) + dz * Math.sin(authoredHeading);
    const localZ = -(dx * Math.sin(authoredHeading) - dz * Math.cos(authoredHeading));
    return {
      x: instance.position.x + localX * Math.cos(currentHeading) - localZ * Math.sin(currentHeading),
      z: instance.position.z + localX * Math.sin(currentHeading) + localZ * Math.cos(currentHeading),
      y: finite(scenario.start.altitudeM, 100),
      headingDeg: wrapDeg(finite(scenario.start.headingDeg, instance.headingDeg)
        + finite(instance.headingDeg, placement.start.headingDeg) - finite(placement.start.headingDeg, instance.headingDeg)),
      localX, localZ,
    };
  }

  function syncPose() {
    sim.aircraft.group.position.copy(sim.position);
    sim.aircraft.group.quaternion.copy(sim.quaternion);
    sim.aircraft.group.updateMatrixWorld(true);
    sim.renderPose.reset(sim.position, sim.quaternion);
    sim.physicsAccumulator = 0;
  }

  function damageFlag() {
    return Boolean((sim.gear?.structuralDamage ?? 0) > 0
      || Object.values(sim.gear?.bodyDamage ?? {}).some(value => Number(value) > 0));
  }

  function bodyContactFlag() {
    return Boolean((sim.telemetry?.bodyContacts?.length ?? 0) > 0
      || (sim.missionPhysicsFrame?.gearResult?.bodyContacts?.length ?? 0) > 0);
  }

  function snapshot(tick) {
    if (!Number.isSafeInteger(tick) || tick < 0 || !manifest) throw new Error('invalid-snapshot-tick');
    const { Atmosphere, attitudeFromQuaternion } = core.physics;
    const position = sim.position;
    const velocity = sim.linearVelocity;
    const instance = requireVessel();
    const deckSample = sim.addonVessels.deckSurfaceAt(position.x, position.z);
    const relative = instance.worldToLocalXZ(position.x, position.z);
    const attitude = attitudeFromQuaternion(sim.quaternion);
    let rates = lastRates;
    if (!previousAttitude || tick !== previousAttitudeTick) {
      const ticks = previousAttitude ? tick - previousAttitudeTick : 0;
      rates = previousAttitude && ticks > 0 ? {
        pitch: (attitude.pitchDeg - previousAttitude.pitchDeg) / (ticks * sim.physicsDt),
        roll: (attitude.rollDeg - previousAttitude.rollDeg) / (ticks * sim.physicsDt),
        yaw: wrapDeg(attitude.headingDeg - previousAttitude.headingDeg) / (ticks * sim.physicsDt),
      } : { pitch: 0, roll: 0, yaw: 0 };
      previousAttitude = attitude;
      previousAttitudeTick = tick;
      lastRates = rates;
    }
    const deckVelocity = deckSample?.deckVelocity ?? instance.velocity ?? { x: 0, y: 0, z: 0 };
    const wind = sim.aero.windWorld ?? { x: 0, y: 0, z: 0 };
    const tas = Math.hypot(velocity.x - wind.x, velocity.y - wind.y, velocity.z - wind.z);
    const density = Atmosphere.getConditions(position.y).densityRatio;
    const terrainHeight = finite(sim.currentTerrain?.getHeight?.(position.x, position.z), 0);
    const deckHeight = instance.position.y + deck.heightM;
    const nearDeck = Math.abs(relative.lx) <= deck.widthM * 0.5 + 15
      && relative.lz >= -deck.lengthM * 0.5 - 20 && relative.lz <= deck.lengthM * 0.5 + 80;
    const surfaceHeight = nearDeck ? Math.max(deckHeight, terrainHeight) : terrainHeight;

    const gearContacts = (sim.gear.contacts ?? []).map(contact => {
      const point = tick === 0 || !contact.worldPos ? position : contact.worldPos;
      const local = instance.worldToLocalXZ(point.x, point.z);
      return { id: contact.id, grounded: Boolean(contact.isGrounded), localX: local.lx, localZ: local.lz,
        sinkRateMs: tick === 0 ? 0 : finite(contact.sinkRateMs, 0) };
    });
    const grounded = gearContacts.some(contact => contact.grounded);
    if (grounded && touchdownLocalZ === null && deckSample?.vesselId === vessel.id && deckSample.inArrestorZone) {
      touchdownLocalZ = relative.lz;
    }
    const distanceToAim = relative.lz - (arrestor.minZ + arrestor.maxZ) * 0.5;
    let glideSlopeErrorDeg = null;
    if (distanceToAim > 5) {
      const targetY = deckHeight + distanceToAim * Math.tan(config.glideslopeDeg * RAD);
      glideSlopeErrorDeg = clamp(Math.atan2(position.y - targetY, distanceToAim) / RAD, -8, 8);
    }
    const deckVx = finite(deckVelocity.x, 0);
    const deckVy = finite(deckVelocity.y, 0);
    const deckVz = finite(deckVelocity.z, 0);

    return {
      tick,
      iasKnots: Atmosphere.msToKnots(Atmosphere.tasToIas(tas, density)),
      tasKnots: Atmosphere.msToKnots(tas),
      groundSpeedKnots: Atmosphere.msToKnots(Math.hypot(velocity.x, velocity.z)),
      pitchDeg: attitude.pitchDeg, rollDeg: attitude.rollDeg, headingDeg: attitude.headingDeg,
      pitchRateDegS: rates.pitch,
      rollRateDegS: rates.roll,
      yawRateDegS: rates.yaw,
      altitudeFt: Atmosphere.metersToFeet(position.y),
      radioAltFt: Atmosphere.metersToFeet(Math.max(0, position.y - surfaceHeight)),
      vsiFpm: Atmosphere.metersToFeet(velocity.y) * 60,
      gForce: finite(sim.telemetry?.gForce, 1),
      centerlineOffsetM: relative.lx,
      headingErrorDeg: wrapDeg(attitude.headingDeg - instance.headingDeg),
      rangeToRampM: Math.max(0, relative.lz - deck.lengthM * 0.5),
      arrestorZoneRemainingM: Math.max(0, relative.lz - arrestor.maxZ),
      glideSlopeErrorDeg,
      weightOnWheels: grounded,
      elevator: sim.controls.elevator, aileron: sim.controls.aileron, rudder: sim.controls.rudder,
      throttle: sim.controls.throttle, brakes: sim.controls.brakes,
      crashed: Boolean(sim.isCrashed), damaged: damageFlag(), bodyContact: bodyContactFlag(),
      vesselId: deckSample?.vesselId ?? null,
      onDeck: Boolean(deckSample),
      inArrestorZone: Boolean(deckSample?.inArrestorZone),
      wireEngaged: sim.addonVessels.wireEngaged?.(vessel.id),
      passedArrestingWires: sim.addonVessels.passedArrestingWires?.(vessel.id),
      localX: relative.lx, localZ: relative.lz,
      deckHeadingDeg: finite(instance.headingDeg, NaN),
      deckRelativeSpeedMps: Math.hypot(velocity.x - deckVx, velocity.z - deckVz),
      sinkRateMps: Math.max(0, -(velocity.y - deckVy)),
      grounded,
      forwardProgressM: touchdownLocalZ === null ? 0 : Math.max(0, touchdownLocalZ - relative.lz),
      gearContacts,
    };
  }

  async function prepare() {
    checkAbort();
    const pilotProgram = options.useAddonPilot ? scenario.pilotProgram : null;
    const pilotSource = pilotProgram ? await loadApprovedAddonSource(pilotProgram, signal) : null;
    checkAbort();
    let module;
    if (scenario.behavior) {
      behaviorRecord = { vesselId: objective.vesselId, kind: scenario.behavior.kind, events: [], checkpoints: [] };
      try {
        const load = options.loadBehavior ?? loadCarrierVisualBehavior;
        module = await load(scenario.behavior, signal);
      } catch {
        behaviorRecord.events.push({ tick: 0, type: 'failed' });
      }
      checkAbort();
    }
    if (scenario.effects) {
      effectsRecord = { vesselId: objective.vesselId, kind: scenario.effects.kind, events: [], checkpoints: [] };
    }
    captureEnvironment();
    const instance = requireVessel();
    if (sim.physicsDt !== 1 / 120) invalid('physics must be 120 Hz');
    sim.setAircraft?.(aircraftDescriptor.id, true);
    if (sim.currentAircraftId !== aircraftDescriptor.id) invalid('addon aircraft is not registered');
    const start = approachStart(instance);
    const relative = instance.worldToLocalXZ(start.x, start.z);
    if (Math.abs(relative.lx) > deck.widthM * 0.5 || relative.lz < deck.lengthM * 0.5 + 5) {
      invalid('approach start is not astern on centerline');
    }
    sim.demoDirector?.stop();
    sim.devRunner?.stop({ pilotPreparation: true });
    sim.shadowDemo?.stop();
    sim.replayDirector?.stop();
    sim.bridgeFlight?.stop();
    sim.autopilot.disengage();
    sim.controls.clearVirtualInputs();
    sim.controls.releaseAllKeys();
    sim.controls.setTouchStick?.(0, 0);
    sim.controls.setTouchRudder?.(0);
    sim.controls.setTouchBrakes?.(0);
    sim.controls.mouseControl = false;
    sim.controls.setParkingBrake(false);
    sim.controls.brakes = 0;
    sim.controls.elevator = sim.controls.aileron = sim.controls.rudder = 0;
    sim.gear.setGearTarget(true);
    sim.gear.gearState = 1;
    sim.gear.resetContacts?.();
    sim.aero.setFlapPosition?.(0);
    sim.aero.spoilers = 0;
    sim.engines.setReverser(false, false);
    sim.windField = null;
    sim.windTimeSeconds = 0;
    sim.aero.windWorld.set(0, 0, 0);
    sim.missionPhysicsFrame = null;
    checkAbort();

    const solution = core.physics.solveTrim(sim.aero, sim.engines, {
      iasKnots: config.approachKnots, altitudeMeters: start.y,
      flightPathAngleDeg: -config.glideslopeDeg, flapsIndex: sim.aero.flapsIndex,
      gearState: 1, spoilers: 0,
    });
    if (!solution.feasible || !solution.handsOffFeasible) invalid('approach trim');
    const heading = start.headingDeg * RAD;
    const gamma = -config.glideslopeDeg * RAD;
    const horizontalSpeed = solution.tas * Math.cos(gamma);
    sim.position.set(start.x, start.y, start.z);
    sim.angularVelocity.set(0, 0, 0);
    sim.linearVelocity.set(Math.sin(heading) * horizontalSpeed, solution.tas * Math.sin(gamma),
      -Math.cos(heading) * horizontalSpeed);
    core.physics.setAttitude(sim.quaternion, {
      headingDeg: start.headingDeg,
      pitchDeg: solution.alphaDeg - config.glideslopeDeg,
    });
    sim.controls.pitchTrim = sim.aero.pitchTrim = solution.handsOffTrimDeg;
    sim.controls.throttle = solution.throttle;
    sim.engines.setThrottle(solution.throttle);
    sim.engines.settleSpool();
    if (sim.aero) { sim.aero.separation = 0; sim.aero.stallSeverity = 0; }
    sim.physicsAccumulator = 0;
    sim.flightWarnings?.reset?.();
    initialControls = Object.fromEntries(AXES.map(axis => [axis, finite(sim.controls[axis], 0)]));
    command = { ...initialControls };
    touchdownLocalZ = null;
    vesselTick = 0;
    previousAttitude = null;
    previousAttitudeTick = null;
    lastRates = { pitch: 0, roll: 0, yaw: 0 };
    ownedLayer = sim.addonVessels;
    previousMissionOwner = ownedLayer.missionOwned;
    ownedLayer.missionOwned = true;
    deckProvider = core.installVesselDeckSurface(sim, sim.addonVessels);
    checkAbort();
    syncPose();
    sim.cameraSystem?.snapToTarget?.(sim.aircraft.group);

    manifest = {
      id: CARRIER_MISSION_ID, missionId: CARRIER_MISSION_ID, type: 'carrier-landing',
      physicsHz: 120, decisionPeriodTicks: 24, timeoutTicks: 180 * 120,
      aircraftId: aircraftDescriptor.id, vesselId: objective.vesselId,
      runwayHeadingDeg: instance.headingDeg,
      runwayThreshold: { x: instance.position.x, y: instance.position.y + deck.heightM, z: instance.position.z },
      runway: { id: objective.vesselId, headingDeg: instance.headingDeg,
        lengthM: deck.lengthM, widthM: deck.widthM, elevationM: deck.heightM },
      carrierPilot: { ...tuning },
      recommendedSpeeds: { approachKnots: config.approachKnots },
      successConditions: { ...limits },
      carrierTrap: { ...limits },
      sensorProfile: { id: 'carrier-navigation-v1', correlatedNoise: noise,
        physicsHz: 120, decisionPeriodTicks: 24, reactionDelayTicks: 24 },
      configuration: { gearDown: true, flapIndex: sim.aero.flapsIndex,
        pitchTrimDeg: solution.handsOffTrimDeg, spoilers: 0, reverser: false },
      environmentSeed: seed, sensorSeed, sensorNoiseEnabled: noise,
      calibration: profile.id,
    };
    const initialSnapshot = snapshot(0);
    if (initialSnapshot.weightOnWheels) invalid('approach spawn is not airborne');
    const trackDeck = {
      position: { ...instance.position }, velocity: { ...instance.velocity },
      headingDeg: instance.headingDeg, widthM: deck.widthM, lengthM: deck.lengthM, heightM: deck.heightM,
    };
    if (behaviorRecord) sim.replayRecorder?.startCarrierLight?.({ ...trackDeck, kind: behaviorRecord.kind }, behaviorRecord.events);
    if (effectsRecord) sim.replayRecorder?.startCarrierEffects?.({ ...trackDeck, kind: effectsRecord.kind }, effectsRecord.events);
    if (module) {
      const view = mountCarrierVisualBehavior(sim.addonVessels.views?.get(instance.id), deck, scenario.behavior.kind);
      behavior = createCarrierVisualBehavior(module, scenario.behavior, seed, view, behaviorRecord);
    }
    if (scenario.effects && effectsRecord) {
      let effectsModule = null;
      try {
        const load = options.loadEffects ?? loadCarrierEffects;
        effectsModule = await load(scenario.effects, signal);
      } catch {
        effectsRecord.events.push({ tick: 0, type: 'failed' });
      }
      if (effectsModule) {
        const view = mountCarrierEffects(sim.addonVessels.views?.get(instance.id), deck);
        effects = createCarrierEffects(effectsModule, scenario.effects, seed, view, effectsRecord);
      }
    }
    return {
      manifest, initialSnapshot, behaviorRecord, effectsRecord,
      ...(pilotSource === null ? {} : { pilotSource, pilotHost: createAddonPilotHost() }),
    };
  }

  function acquire({ human: humanPilot = false } = {}) {
    if (!manifest || acquired) throw new Error('pilot-owner-unavailable');
    savedFlags = {
      disabled: sim.controls.aircraftControlsDisabled,
      blocked: sim.controls.inputBlocked,
      touchThrottleActive: Boolean(sim.touchControls?.throttleActive),
      touchThrottlePointerId: sim.touchControls?.throttlePointerId ?? null,
    };
    human = humanPilot;
    sim.controls.setAircraftControlsDisabled(!human);
    sim.controls.inputBlocked = !human;
    if (sim.touchControls) {
      sim.touchControls.throttleActive = false;
      sim.touchControls.throttlePointerId = null;
    }
    sim.autopilot.disengage();
    acquired = true;
    if (!human) apply(command);
  }

  function apply(next) {
    if (!acquired) throw new Error('pilot-does-not-own-controls');
    for (const axis of AXES) {
      const value = next?.[axis];
      const min = axis === 'throttle' || axis === 'brakes' ? 0 : -1;
      if (!Number.isFinite(value) || value < min || value > 1) throw new Error('invalid-command');
    }
    for (const axis of AXES) sim.controls.setVirtualInput(axis, next[axis]);
    command = { ...next };
  }

  function step() {
    if (!acquired) throw new Error('pilot-does-not-own-controls');
    vesselTick += 1;
    sim.addonVessels.update(sim.physicsDt, vesselTick * sim.physicsDt);
    if (!human) apply(command);
    if (sim.currentTerrain?.isLoaded === false || sim.demoDirector?.isActive || sim.autopilot.master) {
      throw new Error('pilot-control-conflict');
    }
    const fixed = manifest.configuration;
    if (sim.gear.gearState !== 1 || sim.gear.targetGearState !== 1
      || sim.aero.flapsIndex !== fixed.flapIndex || sim.aero.spoilers !== 0
      || sim.engines.reverserActive
      || sim.controls.pitchTrim !== fixed.pitchTrimDeg || sim.aero.pitchTrim !== fixed.pitchTrimDeg) {
      throw new Error(`pilot-fixed-configuration-changed: ${JSON.stringify({
        gear: sim.gear.gearState, targetGear: sim.gear.targetGearState,
        flaps: sim.aero.flapsIndex, expectedFlaps: fixed.flapIndex,
        pitchTrim: sim.controls.pitchTrim, aeroTrim: sim.aero.pitchTrim,
        expectedTrim: fixed.pitchTrimDeg, spoilers: sim.aero.spoilers,
        reverser: sim.engines.reverserActive, parkingBrake: sim.controls.parkingBrake,
      })}`);
    }

    sim.integratePhysics(sim.physicsDt);

    // The arrestor wire is a declared deck contact force, not a pilot command.
    // Once the snapshot has observed touchdown in the zone, decelerate the
    // deck-relative velocity so the aircraft cannot bounce off a simple height
    // step at the deck edge. Physics still owns the resulting position.
    if (touchdownLocalZ !== null && !arrestor.wireCount) {
      const deck = sim.addonVessels.deckSurfaceAt(sim.position.x, sim.position.z);
      if (deck?.vesselId === vessel.id && deck.inArrestorZone) {
        const deckVx = finite(deck.deckVelocity?.x, 0);
        const deckVz = finite(deck.deckVelocity?.z, 0);
        const relativeX = sim.linearVelocity.x - deckVx;
        const relativeZ = sim.linearVelocity.z - deckVz;
        const speed = Math.hypot(relativeX, relativeZ);
        if (speed > 0) {
          const factor = Math.max(0, 1 - finite(deck.arrestorDecelMps2, 18) * sim.physicsDt / speed);
          sim.linearVelocity.x = deckVx + relativeX * factor;
          sim.linearVelocity.z = deckVz + relativeZ * factor;
        }
        // Vertical support stays with the firm-deck gear and body contacts.
        // cgGroundHeightM is a level spawn clearance, not a resting height: a
        // tailwheel airframe sits lower in its three-point attitude, so a CG
        // floor here would hang it off the deck with its wheels unloaded.
      }
    }
    sim.updateFlightRecording?.(sim.physicsDt, { missionOwned: true });
    syncPose();
  }

  function release(reason = null) {
    const endBehavior = behavior?.end(vesselTick);
    behavior = null;
    const endEffects = effects?.end(vesselTick);
    effects = null;
    if (ownedLayer) ownedLayer.missionOwned = previousMissionOwner;
    ownedLayer = null;
    if (reason !== 'trapped') core.clearVesselDeckSurface(sim, deckProvider);
    deckProvider = null;
    const trapped = reason === 'trapped';
    if (acquired) {
      sim.controls.clearVirtualInputs();
      sim.controls.virtualBrakes = null;
      sim.controls.brakes = 0;
      sim.controls.setAircraftControlsDisabled(trapped ? false : savedFlags.disabled);
      sim.controls.inputBlocked = trapped ? false : savedFlags.blocked;
      if (sim.touchControls) {
        sim.touchControls.throttleActive = trapped ? false : savedFlags.touchThrottleActive;
        sim.touchControls.throttlePointerId = trapped ? null : savedFlags.touchThrottlePointerId;
      }
      if (trapped) {
        sim.controls.setParkingBrake(false);
        const savedThrottle = finite(savedEnvironment?.throttle, 0);
        sim.controls.throttle = savedThrottle > 0 ? savedThrottle : 0.25;
        sim.engines?.setThrottle?.(sim.controls.throttle);
      }
      acquired = false;
      savedFlags = null;
    }
    restoreEnvironment({ trapped });
    sim.syncFlowUi?.();
    return Promise.all([endBehavior, endEffects]);
  }

  function createEvaluator() {
    if (!manifest) throw new Error('pilot-owner-unavailable');
    const state = core.carrierTrap.createState(0);
    let result = { status: 'running', reason: null, tick: 0 };
    return {
      update(updated) {
        if (result.status !== 'running') return result;
        if (updated.tick >= manifest.timeoutTicks) {
          result = { ...result, status: 'failed', reason: 'timeout', tick: updated.tick };
          return result;
        }
        result = core.carrierTrap.update(state, updated, limits, result) ?? result;
        result.tick = updated.tick;
        recoveryPhase = state.phase;
        sim.updateAddonScenario?.(sim.physicsDt, result);
        return result;
      },
      result() { return result; },
    };
  }

  return {
    prepare, acquire, apply, step, snapshot, release, createEvaluator,
    stepBehavior(tick, observation) {
      if (scenario.behavior?.kind !== DECK_STATUS_BOARD_KIND) return behavior?.step(tick, observation);
      if (lastBoardPhase !== null) return;
      lastBoardPhase = recoveryPhase;
      return behavior?.step(tick, { recoveryPhase });
    },
    stepBehaviorTransition(tick) {
      if (scenario.behavior?.kind !== DECK_STATUS_BOARD_KIND || lastBoardPhase === recoveryPhase
        || recoveryPhase === 'stopped' || recoveryPhase === 'failed') return;
      lastBoardPhase = recoveryPhase;
      return behavior?.step(tick, { recoveryPhase });
    },
    restoreBehavior(checkpoint) { return behavior?.restore(checkpoint); },
    stepEffects(tick, snapshot) {
      if (!effects || scenario.effects?.kind !== CARRIER_EFFECTS_KIND) return;
      if (snapshot.recoveryPhase !== lastEffectsPhase) lastEffectsPhase = snapshot.recoveryPhase;
      return effects.step(tick, { speedMps: finite(requireVessel().speedMps, 0), phase: lastEffectsPhase });
    },
    stepEffectsTransition(tick, phase) {
      if (!effects || scenario.effects?.kind !== CARRIER_EFFECTS_KIND) return;
      if (!phase || phase === lastEffectsPhase || phase === 'stopped' || phase === 'failed') return;
      lastEffectsPhase = phase;
      return effects.step(tick, { speedMps: finite(requireVessel().speedMps, 0), phase });
    },
    restoreEffects(checkpoint) { return effects?.restore(checkpoint); },
    updateEffects(elapsed) { effects?.update(elapsed); },
    pose() { return { position: sim.position.toArray(), quaternion: sim.quaternion.toArray() }; },
    observe(perception, updated, tick) { return perception.sample(updated, tick); },
  };
}
