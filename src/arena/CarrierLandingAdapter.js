import * as THREE from 'three';
import { Atmosphere } from '../physics/Atmosphere.js';
import { solveTrim } from '../physics/TrimSolver.js';
import { WindField } from '../physics/WindField.js';
import { createCarrierMissionManifest } from './carrierMissionConfig.js';

const RAD = Math.PI / 180;
const AXES = ['elevator', 'aileron', 'rudder', 'throttle', 'brakes'];
const KNOTS_TO_MPS = 0.514444;

/** Trusted carrier approach bridge. The deck is simulated kinematically relative
 * to the simulator origin; the F6F is the active aircraft. */
export class CarrierLandingAdapter {
  constructor(simulation, { windFactory = options => new WindField(options) } = {}) {
    this.sim = simulation;
    this.windFactory = windFactory;
    this.manifest = null;
    this.acquired = false;
    this.savedFlags = null;
    this.initialControls = null;
    this.deck = null;
  }

  async prepare({ missionId = 'carrier-landing-v1', environmentProfile = 'mild-disturbance-v1',
    seed = 1, sensorSeed = seed, noise = environmentProfile !== 'calm-debug-v1',
    carrierPilot, recommendedSpeeds, signal } = {}) {
    if (missionId !== 'carrier-landing-v1' || !['calm-debug-v1', 'mild-disturbance-v1'].includes(environmentProfile)
      || !Number.isSafeInteger(seed) || !Number.isSafeInteger(sensorSeed) || typeof noise !== 'boolean') {
      throw new Error('invalid-scenario: carrier mission/profile/seed');
    }
    if (signal?.aborted) throw new Error('pilot-preparation-aborted');
    const sim = this.sim;
    sim.demoDirector?.stop();
    sim.devRunner?.stop({ pilotPreparation: true });
    sim.shadowDemo?.stop();
    sim.replayDirector?.stop();
    sim.bridgeFlight?.stop();
    await sim.setAirport('coastal', true);
    sim.setAircraft('F6F', true);
    sim.setPreset('cruise', false, true);
    if (sim.physicsDt !== 1 / 120 || sim.currentAircraftId !== 'F6F' || !sim.currentTerrain) {
      throw new Error('invalid-scenario: F6F carrier setup');
    }
    const m = createCarrierMissionManifest({ environmentProfile, ...(carrierPilot ? { carrierPilot } : {}),
      ...(recommendedSpeeds ? { recommendedSpeeds } : {}) });
    this.manifest = m;
    const heading = m.deckHeadingDeg * RAD;
    this.forward = new THREE.Vector3(Math.sin(heading), 0, -Math.cos(heading));
    this.right = new THREE.Vector3(Math.cos(heading), 0, Math.sin(heading));
    this.deck = {
      x: 0, y: 0, z: 0, headingDeg: m.deckHeadingDeg,
      speedMps: m.deckSpeedKnots * KNOTS_TO_MPS,
    };
    this.deck.position = new THREE.Vector3(this.deck.x, this.deck.y, this.deck.z);

    sim.autopilot.disengage();
    sim.controls.clearVirtualInputs();
    sim.controls.releaseAllKeys();
    sim.controls.setTouchStick?.(0, 0);
    sim.controls.setTouchRudder?.(0);
    sim.controls.setTouchBrakes?.(0);
    sim.controls.mouseControl = false;
    sim.controls.setParkingBrake(false);
    sim.controls.brakes = 0;
    sim.gear.setGearTarget(true);
    sim.gear.gearState = 1;
    sim.aero.setFlapPosition(2);
    sim.aero.currentFlapAngle = sim.aero.flapAngles[sim.aero.flapsIndex];
    sim.aero.spoilers = 0;
    sim.engines.setReverser(false, false);
    sim.missionPhysicsFrame = null;
    sim.windField = this.windFactory ? this.windFactory({ profile: environmentProfile, seed,
      runwayHeadingDeg: m.deckHeadingDeg, crosswindSign: seed % 2 === 0 ? 1 : -1 }) : null;
    sim.windTimeSeconds = 0;
    sim.windField?.sample(sim.position, 0, sim.aero.windWorld);

    const gamma = -m.approachStart.glideslopeDeg * RAD;
    const start = m.approachStart;
    sim.position.copy(this.deck.position)
      .addScaledVector(this.forward, -start.rangeM);
    sim.position.y = m.deckHeightM + start.altitudeAboveDeckM;
    const solution = solveTrim(sim.aero, sim.engines, { iasKnots: start.iasKnots,
      altitudeMeters: sim.position.y, flightPathAngleDeg: -start.glideslopeDeg,
      flapsIndex: sim.aero.flapsIndex, gearState: 1, spoilers: 0 });
    if (!solution.feasible || !solution.handsOffFeasible) throw new Error('invalid-scenario: carrier approach trim');
    sim.controls.pitchTrim = sim.aero.pitchTrim = solution.handsOffTrimDeg;
    sim.controls.throttle = solution.throttle;
    sim.engines.setThrottle(solution.throttle);
    sim.engines.settleSpool();
    sim.quaternion.setFromEuler(new THREE.Euler(solution.alphaDeg * RAD + gamma, -heading, 0, 'YXZ'));
    sim.linearVelocity.copy(this.forward).multiplyScalar(solution.tas * Math.cos(gamma));
    sim.linearVelocity.y = solution.tas * Math.sin(gamma);
    sim.gear.resetContacts();
    this.initialControls = Object.fromEntries(AXES.map(axis => [axis, sim.controls[axis]]));
    return { manifest: { ...m, missionId: m.id, aircraftId: m.aircraftId,
      runway: { id: 'cv6-deck', headingDeg: m.deckHeadingDeg, lengthM: m.deckLengthM,
        widthM: m.deckWidthM, elevationM: m.deckHeightM },
      runwayHeadingDeg: m.deckHeadingDeg,
      runwayThreshold: { x: 0, y: m.deckHeightM, z: 0 },
      timeoutTicks: m.timeoutSeconds * m.physicsHz,
      sensorProfile: { id: 'carrier-navigation-v1', correlatedNoise: noise,
        physicsHz: 120, decisionPeriodTicks: 24, reactionDelayTicks: 24 },
      navigationProfile: 'carrier-groove-v1',
      configuration: { gearDown: true, flapIndex: sim.aero.flapsIndex,
        pitchTrimDeg: sim.controls.pitchTrim, spoilers: 0, reverser: false },
      recommendedSpeeds: m.recommendedSpeeds,
      carrierPilot: m.carrierPilot,
    }, initialSnapshot: this.snapshot(0) };
  }

  acquire({ human = false } = {}) {
    const sim = this.sim;
    this.human = human;
    const flags = { disabled: sim.controls.aircraftControlsDisabled, blocked: sim.controls.inputBlocked };
    this.savedFlags = flags;
    sim.controls.setAircraftControlsDisabled(!human);
    sim.controls.inputBlocked = !human;
    sim.autopilot.disengage();
    this.acquired = true;
    if (!human) this.apply(this.initialControls);
  }

  apply(command) {
    if (!this.acquired || this.human) return;
    for (const axis of AXES) if (Number.isFinite(command?.[axis])) this.sim.controls[axis] = command[axis];
  }

  step() {
    if (!this.acquired) throw new Error('adapter-not-acquired');
    if (!this.human) this.apply(this.initialControls);
    const dt = this.sim.physicsDt;
    this.deck.position.addScaledVector(this.forward, this.deck.speedMps * dt);
    this.sim.integratePhysics(dt);
    this.sim.updateFlightRecording?.(dt, { missionOwned: true });
  }

  snapshot(tick) {
    const sim = this.sim, m = this.manifest;
    const deckRelative = sim.position.clone().sub(this.deck.position);
    const rangeToRampM = Math.max(0, -deckRelative.dot(this.forward));
    const right = new THREE.Vector3(Math.cos(m.deckHeadingDeg * RAD), 0, Math.sin(m.deckHeadingDeg * RAD));
    const centerlineOffsetM = deckRelative.dot(right);
    const deckZ = deckRelative.dot(this.forward);
    const inZone = deckZ >= m.arrestorZone.minZ && deckZ <= m.arrestorZone.maxZ;
    const euler = new THREE.Euler().setFromQuaternion(sim.quaternion, 'YXZ');
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(sim.quaternion);
    const tas = sim.linearVelocity.clone().sub(sim.aero.windWorld).length();
    return {
      tick,
      iasKnots: Atmosphere.msToKnots(Atmosphere.tasToIas(tas, Atmosphere.getConditions(sim.position.y).densityRatio)),
      groundSpeedKnots: Atmosphere.msToKnots(Math.hypot(sim.linearVelocity.x, sim.linearVelocity.z)),
      pitchDeg: euler.x / RAD, rollDeg: -euler.z / RAD,
      headingDeg: (Math.atan2(forward.x, -forward.z) / RAD + 360) % 360,
      altitudeFt: Atmosphere.metersToFeet(sim.position.y),
      radioAltFt: Atmosphere.metersToFeet(Math.max(0, sim.position.y - m.deckHeightM)),
      vsiFpm: Atmosphere.metersToFeet(sim.linearVelocity.y) * 60,
      runwayS: -rangeToRampM, centerlineOffsetM,
      heightAboveRunwayM: sim.position.y - m.deckHeightM,
      rangeToRampM,
      arrestorZoneRemainingM: inZone ? 0 : Math.max(0, Math.abs(deckZ - m.arrestorZone.maxZ)),
      inArrestorZone: inZone,
      deckLocalZ: deckZ,
      weightOnWheels: sim.gear.contacts.some(c => c.isGrounded),
      ...Object.fromEntries(AXES.map(axis => [axis, sim.controls[axis]])),
      crashed: Boolean(sim.isCrashed),
      damaged: sim.gear.contacts.some(c => (c.damage ?? 0) > 0) || (sim.gear.structuralDamage ?? 0) > 0,
      bodyContact: Boolean(sim.missionPhysicsFrame?.gearResult?.bodyContacts?.length),
      pilot: sim.pilotPhysiology?.getSnapshot?.() ?? { gZ: sim.telemetry?.gForce ?? 1, consciousness: 1, responsiveness: 1, isGLOC: false },
    };
  }

  pose() { return { position: this.sim.position.toArray(), quaternion: this.sim.quaternion.toArray() }; }

  release() {
    if (!this.acquired) return;
    const controls = this.sim.controls;
    controls.clearVirtualInputs();
    controls.virtualBrakes = null;
    controls.brakes = 0;
    controls.setAircraftControlsDisabled(this.savedFlags?.disabled ?? false);
    controls.inputBlocked = this.savedFlags?.blocked ?? false;
    this.acquired = false;
    this.savedFlags = null;
  }
}
