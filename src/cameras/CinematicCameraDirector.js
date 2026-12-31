import * as THREE from 'three';
import {
  CINEMATIC_SHOTS,
  CINEMATIC_SHOT_HANDLERS,
  MISSILE_POV_ENTRY_RANGE_M,
} from './cinematicShotHandlers.js';

export { CINEMATIC_SHOTS };

/**
 * Cinematic Camera Director
 *
 * Professional cinema director engine for Flight3d:
 * 1. Analyzes recorded flight telemetry (or live flight dynamics) to find drama beats
 *    (takeoff rotation, high-G bank maneuvers, low-pass terrain skimming, touchdowns, crashes).
 * 2. Choreographs Hollywood-style camera sequences with cinematic shot grammar:
 *    - Telephoto Flyby with lens perspective compression and whip-pan follow-through
 *    - Dynamic Orbit Dolly with elevation and distance variation
 *    - High-G Bank Hero cam with dynamic Dutch tilt and centrifugal load shake
 *    - Low-Altitude Terrain / Canyon Skim cam
 *    - Wingtip / Tail-Spine action cam with aerodynamic micro-vibrations
 *    - Runway Touchdown Spotter cam focusing on gear touchdown and rollout
 *    - Lead-In Reverse Chase Hero cam
 * 3. Enforces cinema composition and framing guarantees:
 *    - Rock-solid zero-stutter camera tracking (plane translation carried through rigidly;
 *      no world-space velocity drag lag)
 *    - Centered subject tracking: aircraft is always framed inside the viewport
 *    - Proximity-adaptive dynamic FOV: widens as aircraft approaches to prevent edge clipping
 *    - Altitude-anchored camera placement: camera altitude references aircraft altitude
 *      and enforces strict terrain clearance (+2.5m minimum floor) so the camera is never
 *      buried underground or occluded by hills
 *    - Post-flyby automatic cut: transitions as soon as the jet roars past
 */

/** Scripted cut sequence when the player releases a rail missile. */
const MISSILE_SEQUENCE_EXIT_SHOT = CINEMATIC_SHOTS.DYNAMIC_ORBIT_DOLLY;
const MISSILE_LAUNCH_SECONDS = 0.9;
// The follow cam holds as long as the round is still closing. If it is still
// far at the cap, routine shots take over until the final cut is in range.
const MISSILE_TRACK_MAX_SECONDS = 9.0;
const MISSILE_BANDIT_MAX_SECONDS = 6.0;
const MISSILE_POV_LINGER_SECONDS = 1.4;
const MISSILE_HIT_LINGER_SECONDS = 3.2;
const CRASH_OBSERVE_SECONDS = 4.0;
const DECOY_MATCH_RADIUS_M = 450;
const DECOY_ZOOM_SPREAD_CAP_M = 180;

const SHOT_LIST_NORMAL = [
  CINEMATIC_SHOTS.TELEPHOTO_FLYBY,
  CINEMATIC_SHOTS.DYNAMIC_ORBIT_DOLLY,
  CINEMATIC_SHOTS.WINGTIP_ACTION,
  CINEMATIC_SHOTS.LEAD_IN_TRACKING,
  CINEMATIC_SHOTS.COCKPIT_HERO,
];

const SHOT_LIST_DOGFIGHT = [
  CINEMATIC_SHOTS.DOGFIGHT_PLAYER_TO_BANDIT,
  CINEMATIC_SHOTS.DOGFIGHT_BANDIT_TO_PLAYER,
  CINEMATIC_SHOTS.DOGFIGHT_FLYBY_PLAYER,
  CINEMATIC_SHOTS.DOGFIGHT_FLYBY_BANDIT,
];

const DOGFIGHT_SHOT_SET = new Set([
  ...SHOT_LIST_DOGFIGHT,
  CINEMATIC_SHOTS.MISSILE_FLYBY_BANDIT,
]);

export class CinematicCameraDirector {
  constructor({ camera = null, queryGroundHeight = null } = {}) {
    this.camera = camera;
    this.queryGroundHeight = typeof queryGroundHeight === 'function' ? queryGroundHeight : () => 0;

    // Shot timing & pacing
    this.minShotDuration = 3.0; // Seconds to hold before allowing a routine cut
    this.maxShotDuration = 6.5; // Maximum duration before cutting to new vantage
    this.shotTimer = 0;
    this.totalTimer = 0;
    this.currentShotType = CINEMATIC_SHOTS.DYNAMIC_ORBIT_DOLLY;
    this.lastShotType = null;
    this.shotIndex = 0;

    // Camera kinematics & interpolation state
    this.camPos = new THREE.Vector3();
    this.camUp = new THREE.Vector3(0, 1, 0);
    this.camFov = 50.0;
    this.camFovInitialized = false;
    this.initialized = false;
    this.snapNextFrame = false;

    // Translation tracking to eliminate forward-backward stutter
    this.prevPlanePos = new THREE.Vector3();
    this.prevPlanePosInitialized = false;

    // Shot-specific state variables
    this.orbitAngle = 0;
    this.orbitRadius = 38.0;
    this.orbitHeight = 9.0;
    this.orbitSpeed = 0.24;
    this.flybyWorldPos = new THREE.Vector3();
    this.flybySet = false;
    this.flybyTarget = null;
    this.flybyMissile = null;
    this.wingHardpointIndex = 0;

    // Aircraft geometric bounds for fuselage collision avoidance and exterior mounting
    this.wingspan = 35.8;
    this.fuselageRadiusX = 2.0;
    this.fuselageRadiusY = 2.1;
    this.fuselageCenterY = 0.0;
    this.fuselageLength = 39.0;
    this.tailFinHeight = 6.0;
    this.captainEyePos = new THREE.Vector3(-0.39, 0.85, -12.35);
    this.gearCamOffset = new THREE.Vector3(2.2, -2.4, 6.2);
    this.gearLookTarget = new THREE.Vector3(-0.5, -1.9, -2.5);

    // Rolling telemetry history for live derivative analysis
    this.history = [];
    this.historyWindowSec = 4.0;
    this.wasOnGround = true;

    // Pre-planned replay timeline (when driven from recorded sortie)
    this.replayPlan = null;
    this.replayCursor = 0;

    // Live missile cinematics: launch → follow the missile → bandit POV.
    this.missileSequence = null;
    this.knownMissileIds = new Set();
    this.queuedMissiles = [];
    this.lastCombatMissiles = [];
    this.lastCombatTargets = null;
    this.lastCombatFlares = [];
    this.lastCombatChaff = [];
    this.lastTargetViews = null;
    this.lastWreckPositions = new Map();
    this.missileChaseDir = new THREE.Vector3(0, 0, -1);
    this.dogfightDir = new THREE.Vector3(0, 0, -1);
    this.dogfightShotIndex = 0;
    this.crashObserveTarget = null;
    this.crashObserveTimer = 0;

    // Reusable scratch vectors for zero-GC per-frame update()
    this._planePosDelta = new THREE.Vector3();
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._shotOut = {
      targetCamPos: new THREE.Vector3(),
      targetLook: new THREE.Vector3(),
      targetUp: new THREE.Vector3(0, 1, 0),
      targetFov: 50.0,
      isRigidMount: false,
      isChasingDolly: false,
    };
  }

  reset() {
    this.initialized = false;
    this.camFovInitialized = false;
    this.snapNextFrame = true;
    this.prevPlanePosInitialized = false;
    this.shotTimer = 0;
    this.totalTimer = 0;
    this.currentShotType = CINEMATIC_SHOTS.DYNAMIC_ORBIT_DOLLY;
    this.lastShotType = null;
    this.shotIndex = 0;
    this.history = [];
    this.wasOnGround = true;
    this.orbitAngle = Math.random() * Math.PI * 2;
    this.replayCursor = 0;
    this.flybySet = false;
    this.flybyWorldPos.set(0, 0, 0);
    this.flybyTarget = null;
    this.flybyMissile = null;
    this.missileSequence = null;
    this.knownMissileIds.clear();
    this.queuedMissiles = [];
    this.lastCombatMissiles = [];
    this.lastCombatTargets = null;
    this.lastCombatFlares = [];
    this.lastCombatChaff = [];
    this.lastTargetViews = null;
    this.lastWreckPositions.clear();
    this.dogfightShotIndex = 0;
    this.crashObserveTarget = null;
    this.crashObserveTimer = 0;
  }

  /**
   * Set ground elevation query callback.
   */
  setTerrainQuery(fn) {
    if (typeof fn === 'function') this.queryGroundHeight = fn;
  }

  /**
   * Configure director dimensions and hardpoint mounts to match the active aircraft.
   */
  loadAircraftConfig(config = {}) {
    const cockpit = config.cockpit || {};
    const aero = config.aerodynamics || {};
    this.wingspan = aero.wingspanM ?? 35.8;

    if (cockpit.captainEyePos) {
      this.captainEyePos = new THREE.Vector3(cockpit.captainEyePos.x, cockpit.captainEyePos.y, cockpit.captainEyePos.z);
    }
    if (cockpit.gearCamOffset) {
      this.gearCamOffset = new THREE.Vector3(cockpit.gearCamOffset.x, cockpit.gearCamOffset.y, cockpit.gearCamOffset.z);
    }
    if (cockpit.gearLookTarget) {
      this.gearLookTarget = new THREE.Vector3(cockpit.gearLookTarget.x, cockpit.gearLookTarget.y, cockpit.gearLookTarget.z);
    }

    if (config.id === 'F16') {
      this.fuselageRadiusX = 1.3;
      this.fuselageRadiusY = 1.3;
      this.fuselageCenterY = 0.0;
      this.fuselageLength = 15.0;
      this.tailFinHeight = 2.4;
    } else if (config.id === 'C172') {
      this.fuselageRadiusX = 1.0;
      this.fuselageRadiusY = 1.1;
      this.fuselageCenterY = 0.1;
      this.fuselageLength = 8.5;
      this.tailFinHeight = 1.8;
    } else {
      // Boeing 737-800 default
      this.fuselageRadiusX = 2.0;
      this.fuselageRadiusY = 2.1;
      this.fuselageCenterY = 0.0;
      this.fuselageLength = 39.0;
      this.tailFinHeight = 6.0;
    }
  }

  /**
   * Enforces strict clearance from the aircraft fuselage envelope.
   * If the camera position is inside or intersecting the fuselage bounding cylinder/capsule,
   * it pushes the position outward along the radial axis to ensure the camera is NEVER inside
   * the aircraft body.
   */
  enforceFuselageClearance(pos, planePos, planeQuat) {
    if (!pos || !planePos || !planeQuat) return;

    const rel = pos.clone().sub(planePos);
    const invQuat = planeQuat.clone().invert();
    const local = rel.applyQuaternion(invQuat);

    const radX = (this.fuselageRadiusX ?? 2.0) + 0.6;
    const radY = (this.fuselageRadiusY ?? 2.1) + 0.6;
    const centerY = this.fuselageCenterY ?? 0.0;
    const halfLen = (this.fuselageLength ?? 39.0) * 0.52;
    const noseZ = -halfLen;
    const tailZ = halfLen;

    if (local.z >= noseZ && local.z <= tailZ) {
      let taper = 1.0;
      if (local.z < 0) {
        taper = 0.6 + 0.4 * (1.0 - Math.min(1.0, Math.abs(local.z) / Math.abs(noseZ)));
      } else {
        taper = 0.6 + 0.4 * (1.0 - Math.min(1.0, local.z / tailZ));
      }
      taper = Math.max(0.5, Math.min(1.0, taper));

      const effRadX = radX * taper;
      const effRadY = radY * taper;

      const normX = local.x / effRadX;
      const normY = (local.y - centerY) / effRadY;
      const distSq = normX * normX + normY * normY;

      if (distSq < 1.0) {
        const dist = Math.sqrt(distSq);
        if (dist > 0.001) {
          local.x = (normX / dist) * effRadX;
          local.y = centerY + (normY / dist) * effRadY;
        } else {
          local.y = centerY + effRadY;
        }
        pos.copy(local.applyQuaternion(planeQuat).add(planePos));
      }
    }
  }

  /**
   * Enforces lateral clearance if the camera was pushed upward by ground clearance clamp
   * while positioned beneath the aircraft fuselage.
   */
  enforceLateralFuselageClearance(pos, planePos, planeQuat) {
    if (!pos || !planePos || !planeQuat) return;
    const rel = pos.clone().sub(planePos);
    const invQuat = planeQuat.clone().invert();
    const local = rel.applyQuaternion(invQuat);

    const radX = (this.fuselageRadiusX ?? 2.0) + 0.6;
    const radY = (this.fuselageRadiusY ?? 2.1) + 0.6;
    const centerY = this.fuselageCenterY ?? 0.0;
    const halfLen = (this.fuselageLength ?? 39.0) * 0.52;

    if (local.z >= -halfLen && local.z <= halfLen) {
      const normX = local.x / radX;
      const normY = (local.y - centerY) / radY;
      if (normX * normX + normY * normY < 1.0) {
        const sign = local.x >= 0 ? 1 : -1;
        local.x = sign * radX;
        pos.copy(local.applyQuaternion(planeQuat).add(planePos));
      }
    }
  }

  /**
   * Analyze recorded flight sortie samples and produce a structured drama plan
   * with key cinematic beats and a timed shot sequence.
   */
  static analyzeFlightRecording(report) {
    if (!report || !Array.isArray(report.samples) || report.samples.length < 2) {
      return {
        beats: [],
        shots: [],
        durationSec: report?.durationSec ?? 0,
        summary: 'Insufficient telemetry samples for cinematic replay analysis.',
      };
    }

    const samples = report.samples;
    const duration = report.durationSec ?? samples.at(-1).timeSec;
    const beats = [];

    // 1. Detect Takeoff Rotation beat
    const takeoffSample = samples.find(s => s.altitudeFt > 15 && s.iasKnots > 60);
    if (takeoffSample) {
      beats.push({
        timeSec: takeoffSample.timeSec,
        type: 'TAKEOFF_ROTATION',
        description: `Liftoff rotation at ${Math.round(takeoffSample.iasKnots)} kt`,
      });
    }

    // 2. Detect Extreme G-Force peaks (> 2.4 G or minimum < 0.2 G)
    let maxGSample = samples[0];
    for (const s of samples) {
      if ((s.gForce ?? 1) > (maxGSample.gForce ?? 1)) maxGSample = s;
    }
    if ((maxGSample.gForce ?? 1) >= 2.2) {
      beats.push({
        timeSec: maxGSample.timeSec,
        type: 'HIGH_G_PEAK',
        gForce: maxGSample.gForce,
        description: `Maximum aerodynamic pull: ${(maxGSample.gForce).toFixed(1)} G`,
      });
    }

    // 3. Detect Steepest Bank Turn (|rollDeg| > 45°)
    let maxBankSample = samples[0];
    for (const s of samples) {
      if (Math.abs(s.rollDeg ?? 0) > Math.abs(maxBankSample.rollDeg ?? 0)) maxBankSample = s;
    }
    if (Math.abs(maxBankSample.rollDeg ?? 0) >= 40) {
      beats.push({
        timeSec: maxBankSample.timeSec,
        type: 'STEEP_BANK',
        rollDeg: maxBankSample.rollDeg,
        description: `Knife-edge turn: ${Math.round(Math.abs(maxBankSample.rollDeg))}° bank`,
      });
    }

    // 4. Detect Low Altitude High-Speed Pass (altitude < 250ft & IAS > 200kt)
    const lowPassSample = samples.find(s => s.altitudeFt > 15 && s.altitudeFt < 250 && s.iasKnots > 200);
    if (lowPassSample) {
      beats.push({
        timeSec: lowPassSample.timeSec,
        type: 'LOW_PASS',
        altitudeFt: lowPassSample.altitudeFt,
        description: `High-speed terrain skim: ${Math.round(lowPassSample.altitudeFt)} ft at ${Math.round(lowPassSample.iasKnots)} kt`,
      });
    }

    // 5. Touchdowns and Crashes
    if (Array.isArray(report.touchdowns)) {
      for (const td of report.touchdowns) {
        beats.push({
          timeSec: td.timeSec,
          type: 'TOUCHDOWN',
          sinkRateFpm: td.sinkRateFpm,
          description: `Runway contact: sink rate ${Math.round(td.sinkRateFpm)} ft/min, ${td.contactG?.toFixed(1) ?? '1.0'} G`,
        });
      }
    }
    if (report.crash) {
      beats.push({
        timeSec: report.crash.timeSec ?? duration,
        type: 'CRASH',
        impactSpeed: report.crash.speedKnots,
        description: `Accident impact: ${report.crash.name || 'Collision'}`,
      });
    }

    // Sort beats by timestamp
    beats.sort((a, b) => a.timeSec - b.timeSec);

    // Generate ordered shot list covering entire duration with cinematic rhythm
    const shots = [];
    let curTime = 0;
    const shotRoster = [
      CINEMATIC_SHOTS.TELEPHOTO_FLYBY,
      CINEMATIC_SHOTS.DYNAMIC_ORBIT_DOLLY,
      CINEMATIC_SHOTS.WINGTIP_ACTION,
      CINEMATIC_SHOTS.LEAD_IN_TRACKING,
      CINEMATIC_SHOTS.HIGH_G_BANK_HERO,
      CINEMATIC_SHOTS.COCKPIT_HERO,
    ];
    let rosterIdx = 0;

    while (curTime < duration - 0.5) {
      // Check if there is an imminent drama beat within the next 4 seconds
      const nextBeat = beats.find(b => b.timeSec >= curTime && b.timeSec <= curTime + 4.5);
      let shotType;
      let shotDuration = 4.2;

      if (nextBeat) {
        if (nextBeat.type === 'HIGH_G_PEAK' || nextBeat.type === 'STEEP_BANK') {
          shotType = CINEMATIC_SHOTS.HIGH_G_BANK_HERO;
        } else if (nextBeat.type === 'LOW_PASS') {
          shotType = CINEMATIC_SHOTS.TERRAIN_CANYON_SKIM;
        } else if (nextBeat.type === 'TOUCHDOWN') {
          shotType = CINEMATIC_SHOTS.TOUCHDOWN_SPOTTER;
        } else if (nextBeat.type === 'TAKEOFF_ROTATION') {
          shotType = CINEMATIC_SHOTS.TELEPHOTO_FLYBY;
        } else {
          shotType = CINEMATIC_SHOTS.WINGTIP_ACTION;
        }
        // Align cut so the beat falls inside the shot
        shotDuration = Math.max(3.0, (nextBeat.timeSec - curTime) + 2.5);
      } else {
        shotType = shotRoster[rosterIdx % shotRoster.length];
        rosterIdx++;
        shotDuration = 4.5;
      }

      // Bound remaining flight duration
      if (curTime + shotDuration > duration) {
        shotDuration = duration - curTime;
      }
      if (shotDuration < 2.0 && shots.length > 0) {
        shots.at(-1).endTime = duration;
        shots.at(-1).duration = shots.at(-1).endTime - shots.at(-1).startTime;
        break;
      }

      shots.push({
        index: shots.length,
        type: shotType,
        startTime: curTime,
        endTime: curTime + shotDuration,
        duration: shotDuration,
        beat: nextBeat?.type ?? null,
      });

      curTime += shotDuration;
    }

    return {
      beats,
      shots,
      durationSec: duration,
      summary: `Cinematic Director choreographed ${shots.length} shots across ${duration.toFixed(1)}s with ${beats.length} dramatic highlight beats.`,
    };
  }

  /**
   * Load a pre-computed replay plan into the director for replay playback.
   */
  loadReplayPlan(plan) {
    this.replayPlan = plan;
    this.replayCursor = 0;
    this.reset();
  }

  /**
   * A rail release is an event, not a telemetry trend: cut immediately into the
   * launch beat, then follow the missile and finish from the bandit's seat.
   */
  detectMissileLaunch(missiles, targets, planePos = null, planeQuat = null) {
    this.lastCombatTargets = Array.isArray(targets) ? targets : null;
    if (!Array.isArray(missiles) || !missiles.length) return;
    if (this.replayPlan?.shots?.length) return;

    // Prioritize candidate missiles: lethal > hit > age
    const candidates = [...missiles].sort((a, b) => {
      const aScore = a?.lethal ? 2 : (a?.hit ? 1 : 0);
      const bScore = b?.lethal ? 2 : (b?.hit ? 1 : 0);
      if (aScore !== bScore) return bScore - aScore;
      return (a?.age ?? 0) - (b?.age ?? 0);
    });

    for (const missile of candidates) {
      if (!missile?.alive || this.knownMissileIds.has(missile.id)) continue;
      this.knownMissileIds.add(missile.id);
      // A missile already downrange when DIRECTOR is selected is not a launch.
      if ((missile.age ?? 0) > 2.0) continue;

      // If a lethal round launches while tracking a non-lethal round, take over immediately!
      if (this.missileSequence && missile.lethal && !this.missileSequence.missile?.lethal) {
        const oldSeq = this.missileSequence;
        if (oldSeq.missile?.alive) {
          this.queuedMissiles.push({
            missile: oldSeq.missile,
            target: oldSeq.target,
            planePos: oldSeq.planePos,
            planeQuat: oldSeq.planeQuat,
          });
        }
        this.beginMissileSequence(missile, targets, planePos, planeQuat);
        continue;
      }

      // Replays own their timeline, and one launch sequence plays at a time.
      // Queue follow-up salvo launches so a missed lead missile never hides a
      // subsequent kill (#782).
      if (this.missileSequence) {
        const queuedTarget = (missile.target?.alive && missile.target.type !== 'flare' && missile.target.type !== 'chaff')
          ? missile.target
          : this.nearestAliveTarget(missile, targets);
        this.queuedMissiles.push({
          missile,
          target: queuedTarget,
          planePos: planePos?.clone?.() ?? null,
          planeQuat: planeQuat?.clone?.() ?? null,
        });
        continue;
      }
      this.beginMissileSequence(missile, targets, planePos, planeQuat);
    }
  }

  resolveTargetPosition(target, preferWreck = false) {
    if (!target) return null;
    const isObservingWreck = preferWreck || (this.crashObserveTimer > 0 && this.crashObserveTarget?.id === target.id);
    if (!isObservingWreck && target.alive) {
      if (target.id != null) this.lastWreckPositions.delete(target.id);
      return target.position ?? null;
    }
    if (this.lastTargetViews) {
      const view = this.lastTargetViews.get?.(target.id);
      const wreckObj = view?.wreck ? view : (view?.detachedWreck?.wreck ? view.detachedWreck : null);
      if (wreckObj?.mesh?.position) {
        if (target.id != null) {
          this.lastWreckPositions.set(target.id, wreckObj.mesh.position.clone());
        }
        return wreckObj.mesh.position;
      }
    }
    if (target.id != null && this.lastWreckPositions.has(target.id)) {
      return this.lastWreckPositions.get(target.id);
    }
    return target.position ?? null;
  }

  resolveTargetForward(target) {
    if (!target) return new THREE.Vector3(0, 0, -1);
    if (target.velocity && target.velocity.lengthSq() > 1.0) {
      return target.velocity.clone().normalize();
    }
    if (this.lastTargetViews && target.id != null) {
      const view = this.lastTargetViews.get?.(target.id);
      const mesh = view?.mesh || view?.wreck?.mesh;
      if (mesh?.quaternion) {
        return new THREE.Vector3(0, 0, -1).applyQuaternion(mesh.quaternion).normalize();
      }
    }
    if (target.quaternion) {
      return new THREE.Vector3(0, 0, -1).applyQuaternion(target.quaternion).normalize();
    }
    if (target.prevPosition && target.position && target.position.distanceToSquared(target.prevPosition) > 0.01) {
      return target.position.clone().sub(target.prevPosition).normalize();
    }
    return new THREE.Vector3(0, 0, -1);
  }

  findActiveChasingMissile(bandit, missiles = this.lastCombatMissiles) {
    if (!bandit) return null;
    const banditPos = this.resolveTargetPosition(bandit);
    if (!banditPos) return null;
    if (this.missileSequence?.missile?.alive && (this.missileSequence.target === bandit || this.missileSequence.target?.id === bandit.id)) {
      return this.missileSequence.missile;
    }
    if (!Array.isArray(missiles) || !missiles.length) return null;
    let best = null;
    let bestDist = Infinity;
    for (const m of missiles) {
      if (!m || !m.alive || !m.position) continue;
      const isTarget = m.target === bandit || (m.target?.id != null && bandit.id != null && m.target.id === bandit.id);
      const dist = m.position.distanceTo(banditPos);
      if (isTarget || dist < 3500) {
        if (dist < bestDist) {
          best = m;
          bestDist = dist;
        }
      }
    }
    return best;
  }

  hasAliveTargets(targets = this.lastCombatTargets) {
    if (!Array.isArray(targets) || !targets.length) return false;
    return targets.some(t => Boolean(t?.alive && t.position));
  }

  nearestAliveTargetToPoint(point, targets = this.lastCombatTargets) {
    if (!point || !Array.isArray(targets)) return null;
    let nearest = null;
    let nearestRangeSq = Infinity;
    for (const candidate of targets) {
      if (!candidate?.alive || !candidate.position) continue;
      const rangeSq = candidate.position.distanceToSquared(point);
      if (rangeSq < nearestRangeSq) {
        nearest = candidate;
        nearestRangeSq = rangeSq;
      }
    }
    return nearest;
  }

  collectBanditDecoys(target, targetPos) {
    if (!targetPos) return { spread: 0, centroid: null, count: 0 };
    const radiusSq = DECOY_MATCH_RADIUS_M * DECOY_MATCH_RADIUS_M;
    let maxDist = 0;
    let count = 0;
    const sum = new THREE.Vector3();
    for (const list of [this.lastCombatFlares, this.lastCombatChaff]) {
      if (!Array.isArray(list)) continue;
      for (const decoy of list) {
        if (!decoy?.alive || !decoy.position) continue;
        if (decoy.sourceId != null && target?.id != null && decoy.sourceId !== target.id) continue;
        const distSq = decoy.position.distanceToSquared(targetPos);
        if (distSq > radiusSq) continue;
        const dist = Math.sqrt(distSq);
        if (dist > maxDist) maxDist = dist;
        sum.add(decoy.position);
        count++;
      }
    }
    if (!count) return { spread: 0, centroid: null, count: 0 };
    const centroid = sum.divideScalar(count);
    const offset = centroid.clone().sub(targetPos);
    if (offset.lengthSq() > DECOY_ZOOM_SPREAD_CAP_M * DECOY_ZOOM_SPREAD_CAP_M) {
      offset.setLength(DECOY_ZOOM_SPREAD_CAP_M);
      centroid.copy(targetPos).add(offset);
    }
    return {
      spread: Math.min(DECOY_ZOOM_SPREAD_CAP_M, maxDist),
      centroid,
      count,
    };
  }

  beginMissileSequence(missile, targets, planePos = null, planeQuat = null, initialTarget = null) {
    const missileTarget = missile.target?.alive && missile.target.type !== 'flare' && missile.target.type !== 'chaff'
      ? missile.target
      : null;
    const target = initialTarget?.alive ? initialTarget : (missileTarget || this.nearestAliveTarget(missile, targets));
    // Latch the launch rail side once. Recomputing it from the live missile
    // offset can flip the camera across the fuselage if the round crosses the
    // centreline or the jet rolls immediately after release.
    let stationSide = null;
    if (planePos && planeQuat) {
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(planeQuat);
      const offset = missile.position.clone().sub(planePos);
      if (offset.lengthSq() > 1e-6) stationSide = offset.dot(right) >= 0 ? 1 : -1;
    }
    const targetPos = this.resolveTargetPosition(target);
    const targetStates = new Map();
    if (Array.isArray(targets)) {
      for (const t of targets) {
        if (t?.id != null) {
          targetStates.set(t.id, {
            damage: t.damage ?? 0,
            alive: Boolean(t.alive),
          });
        }
      }
    }
    this.missileSequence = {
      missile,
      target,
      phase: 'launch',
      phaseTime: 0,
      missileDeathTime: null,
      stationSide,
      lastMissilePos: missile.position.clone(),
      lastTargetPos: targetPos ? targetPos.clone() : null,
      lastTargetDamage: target?.damage ?? 0,
      lastTargetAlive: Boolean(target?.alive),
      targetStates,
      hitDetected: false,
      hitTime: 0,
      hitPos: null,
    };
    this.missileChaseDir.copy(missile.velocity || new THREE.Vector3(0, 0, -1));
    if (this.missileChaseDir.lengthSq() < 1e-6) this.missileChaseDir.set(0, 0, -1);
    else this.missileChaseDir.normalize();
    this.switchShot(CINEMATIC_SHOTS.MISSILE_LAUNCH);
  }

  nearestAliveTarget(missile, targets) {
    return this.nearestAliveTargetToPoint(missile?.position, targets);
  }

  advanceMissileSequence(dt) {
    const sequence = this.missileSequence;
    if (!sequence) return;
    sequence.phaseTime += dt;
    if (sequence.missile?.position) sequence.lastMissilePos.copy(sequence.missile.position);
    const resolvedTargetPos = this.resolveTargetPosition(sequence.target, Boolean(sequence.hitDetected));
    if (resolvedTargetPos) {
      if (!sequence.lastTargetPos) sequence.lastTargetPos = resolvedTargetPos.clone();
      else sequence.lastTargetPos.copy(resolvedTargetPos);
    }

    // Detect impact/damage/kill so we follow the burning bandit & trailing fireball.
    if (!sequence.hitDetected) {
      if (sequence.target) {
        const targetDamage = sequence.target.damage ?? 0;
        const killed = sequence.lastTargetAlive && !sequence.target.alive;
        const damaged = targetDamage > sequence.lastTargetDamage + 1e-4;
        if (killed || damaged) {
          sequence.hitDetected = true;
          sequence.hitTime = 0;
          sequence.hitPos = sequence.lastTargetPos ? sequence.lastTargetPos.clone() : sequence.lastMissilePos.clone();
        }
        sequence.lastTargetDamage = targetDamage;
        sequence.lastTargetAlive = Boolean(sequence.target.alive);
        if (sequence.target.id != null && sequence.targetStates) {
          sequence.targetStates.set(sequence.target.id, {
            damage: targetDamage,
            alive: sequence.lastTargetAlive,
          });
        }
      }
      if (!sequence.hitDetected && Array.isArray(this.lastCombatTargets)) {
        if (!sequence.targetStates) sequence.targetStates = new Map();
        for (const candidate of this.lastCombatTargets) {
          if (!candidate || candidate.id == null || candidate === sequence.target) continue;
          const previous = sequence.targetStates.get(candidate.id);
          const currentDamage = candidate.damage ?? 0;
          const currentAlive = Boolean(candidate.alive);
          if (previous) {
            const freshKilled = previous.alive && !currentAlive;
            const freshDamaged = currentDamage > previous.damage + 1e-4;
            if (freshKilled || freshDamaged) {
              const pos = this.resolveTargetPosition(candidate, true);
              if (pos && sequence.lastMissilePos.distanceTo(pos) < 2500) {
                sequence.target = candidate;
                sequence.lastTargetPos = pos.clone();
                sequence.hitDetected = true;
                sequence.hitTime = 0;
                sequence.hitPos = pos.clone();
                sequence.lastTargetDamage = currentDamage;
                sequence.lastTargetAlive = currentAlive;
                sequence.targetStates.set(candidate.id, { damage: currentDamage, alive: currentAlive });
                break;
              }
            }
          }
          sequence.targetStates.set(candidate.id, { damage: currentDamage, alive: currentAlive });
        }
      }
    }
    if (sequence.hitDetected) sequence.hitTime += dt;

    // The system splices dead missiles out of its live array; keep our own
    // reference so the shot still has geometry for the final frames.
    if (sequence.missile && !sequence.missile.alive && sequence.missileDeathTime === null) {
      sequence.missileDeathTime = 0;
    }
    if (sequence.missileDeathTime !== null) sequence.missileDeathTime += dt;

    if (sequence.phase === 'launch') {
      if (sequence.hitDetected) {
        this.setMissileSequencePhase('bandit');
      } else if (sequence.phaseTime >= MISSILE_LAUNCH_SECONDS) {
        this.setMissileSequencePhase('track');
      }
    } else if (sequence.phase === 'track') {
      const range = sequence.target && sequence.lastTargetPos
        ? sequence.lastMissilePos.distanceTo(sequence.lastTargetPos)
        : Infinity;
      if (sequence.hitDetected) {
        this.setMissileSequencePhase('bandit');
      } else if (sequence.missileDeathTime !== null) {
        this.endMissileSequence();
      } else if (range <= MISSILE_POV_ENTRY_RANGE_M) {
        this.setMissileSequencePhase('bandit');
      } else {
        if (!sequence.missile?.lethal && this.queuedMissiles.length) {
          const betterIdx = this.queuedMissiles.findIndex(q => q.missile?.alive && (q.missile.lethal || (q.target && q.missile.position.distanceTo(q.target.position) < range - 300)));
          if (betterIdx !== -1) {
            const better = this.queuedMissiles.splice(betterIdx, 1)[0];
            this.beginMissileSequence(better.missile, this.lastCombatTargets, better.planePos, better.planeQuat, better.target);
            return;
          }
        }
        if (sequence.phaseTime >= MISSILE_TRACK_MAX_SECONDS) {
          if (sequence.target && sequence.lastTargetPos) this.setMissileSequencePhase('approach');
          else this.endMissileSequence();
        }
      }
    } else if (sequence.phase === 'approach') {
      if (sequence.hitDetected || (sequence.lastTargetPos && sequence.lastMissilePos.distanceTo(sequence.lastTargetPos) <= MISSILE_POV_ENTRY_RANGE_M)) {
        this.setMissileSequencePhase('bandit');
        return;
      }
      if (sequence.missileDeathTime !== null || !sequence.target || !sequence.lastTargetPos) {
        this.endMissileSequence();
        return;
      }
    } else if (sequence.phase === 'bandit') {
      const lingerSeconds = sequence.hitDetected ? MISSILE_HIT_LINGER_SECONDS : MISSILE_POV_LINGER_SECONDS;
      const expired = sequence.missileDeathTime !== null
        ? sequence.missileDeathTime >= lingerSeconds
        : sequence.phaseTime >= MISSILE_BANDIT_MAX_SECONDS;
      if (expired) this.endMissileSequence();
    }
  }

  setMissileSequencePhase(phase) {
    this.missileSequence.phase = phase;
    this.missileSequence.phaseTime = 0;
    if (phase === 'track') this.switchShot(CINEMATIC_SHOTS.MISSILE_TRACK);
    else if (phase === 'bandit') this.switchShot(CINEMATIC_SHOTS.BANDIT_POV);
    else this.switchShot(this.hasAliveTargets() ? CINEMATIC_SHOTS.DOGFIGHT_PLAYER_TO_BANDIT : MISSILE_SEQUENCE_EXIT_SHOT);
  }

  endMissileSequence() {
    this.queuedMissiles.sort((a, b) => {
      const aScore = a.missile?.lethal ? 2 : (a.missile?.hit ? 1 : 0);
      const bScore = b.missile?.lethal ? 2 : (b.missile?.hit ? 1 : 0);
      return bScore - aScore;
    });

    while (this.queuedMissiles.length) {
      const next = this.queuedMissiles.shift();
      if (!next?.missile?.alive) continue;
      this.beginMissileSequence(next.missile, this.lastCombatTargets, next.planePos, next.planeQuat, next.target);
      if ((next.missile.age ?? 0) >= MISSILE_LAUNCH_SECONDS) {
        const seq = this.missileSequence;
        const range = seq.target && seq.lastTargetPos
          ? next.missile.position.distanceTo(seq.lastTargetPos)
          : Infinity;
        this.setMissileSequencePhase(range <= MISSILE_POV_ENTRY_RANGE_M ? 'bandit' : 'track');
      }
      return;
    }
    const finishedSeq = this.missileSequence;
    if (finishedSeq?.hitDetected && finishedSeq.target) {
      this.crashObserveTarget = finishedSeq.target;
      this.crashObserveTimer = CRASH_OBSERVE_SECONDS;
    }
    this.missileSequence = null;
    this.dogfightShotIndex = 0;
    const stayInDogfight = this.hasAliveTargets() || Boolean(this.crashObserveTarget);
    this.switchShot(stayInDogfight ? CINEMATIC_SHOTS.DOGFIGHT_PLAYER_TO_BANDIT : MISSILE_SEQUENCE_EXIT_SHOT);
  }

  /**
   * Evaluate whether a shot transition should occur right now.
   */
  evaluateShotCut(flightState, dt) {
    this.shotTimer += dt;
    this.totalTimer += dt;

    if (this.crashObserveTimer > 0) {
      this.crashObserveTimer -= dt;
      if (this.crashObserveTimer <= 0) {
        this.crashObserveTimer = 0;
        this.crashObserveTarget = null;
      }
    }

    // A launch sequence owns the cut rhythm through launch, follow and the
    // final bandit POV. While the missile is still closing, routine shots run.
    if (this.missileSequence) {
      this.advanceMissileSequence(dt);
      if (!this.missileSequence || this.missileSequence.phase !== 'approach') return;
    }

    // If driven by a replay plan, cut when the plan timeline advances
    const hasReplayPlan = Boolean(this.replayPlan?.shots?.length);
    if (hasReplayPlan) {
      const planShot = this.replayPlan.shots.find(
        s => this.totalTimer >= s.startTime && this.totalTimer < s.endTime
      );
      if (planShot) {
        if (planShot.type !== this.currentShotType) {
          this.switchShot(planShot.type, flightState);
        }
        return;
      }
      if (this.totalTimer >= this.replayPlan.durationSec) {
        return; // Retain final shot
      }
    }

    const onGround = Boolean(flightState.onGround);
    const gForce = flightState.gForce ?? 1.0;
    const rollDeg = Math.abs(flightState.rollDeg ?? 0);
    const ias = flightState.iasKnots ?? 0;
    const agl = flightState.altitudeFt ?? 1000;
    const observingCrash = Boolean(!onGround && this.crashObserveTarget && this.crashObserveTimer > 0);
    const inDogfight = !onGround && !hasReplayPlan && (this.hasAliveTargets() || observingCrash);

    // Hold user-to-bandit POV while watching the downed bandit crash.
    if (observingCrash) {
      if (this.currentShotType !== CINEMATIC_SHOTS.DOGFIGHT_PLAYER_TO_BANDIT) {
        this.switchShot(CINEMATIC_SHOTS.DOGFIGHT_PLAYER_TO_BANDIT, flightState);
      }
      return;
    }

    // Dramatic Instant Cut Triggers (only if minimum hold time satisfied)
    if (this.shotTimer >= this.minShotDuration) {
      // 1. Touchdown event (transition from air to ground)
      if (!this.wasOnGround && onGround) {
        this.switchShot(CINEMATIC_SHOTS.TOUCHDOWN_SPOTTER, flightState);
        this.wasOnGround = onGround;
        return;
      }

      if (!inDogfight) {
        // 2. High-G maneuver or knife-edge bank (non-dogfight aerobatic drama)
        if ((gForce > 2.4 || rollDeg > 45) && this.currentShotType !== CINEMATIC_SHOTS.HIGH_G_BANK_HERO) {
          this.switchShot(CINEMATIC_SHOTS.HIGH_G_BANK_HERO, flightState);
          this.wasOnGround = onGround;
          return;
        }

        // 3. Low-altitude high-speed terrain skimming (only in active low trench)
        if (agl < 180 && ias > 220 && !onGround && this.currentShotType !== CINEMATIC_SHOTS.TERRAIN_CANYON_SKIM) {
          this.switchShot(CINEMATIC_SHOTS.TERRAIN_CANYON_SKIM, flightState);
          this.wasOnGround = onGround;
          return;
        }
      }
    }

    this.wasOnGround = onGround;

    // In dogfight mode, immediately adopt dogfight framing if currently on a non-dogfight shot.
    if (inDogfight && !DOGFIGHT_SHOT_SET.has(this.currentShotType) && this.shotTimer >= 0.25) {
      this.dogfightShotIndex = 0;
      this.switchShot(SHOT_LIST_DOGFIGHT[0], flightState);
      return;
    }

    // Paced Cut Rhythm (maxShotDuration reached)
    if (this.shotTimer >= this.maxShotDuration) {
      if (inDogfight) {
        this.dogfightShotIndex = (this.dogfightShotIndex + 1) % SHOT_LIST_DOGFIGHT.length;
        let nextDogfight = SHOT_LIST_DOGFIGHT[this.dogfightShotIndex];
        const bandit = this.nearestAliveTargetToPoint(this.camPos, this.lastCombatTargets);
        const chasingMissile = this.findActiveChasingMissile(bandit, this.lastCombatMissiles);
        if (chasingMissile && (nextDogfight === CINEMATIC_SHOTS.DOGFIGHT_FLYBY_BANDIT || nextDogfight === CINEMATIC_SHOTS.DOGFIGHT_BANDIT_TO_PLAYER)) {
          nextDogfight = CINEMATIC_SHOTS.MISSILE_FLYBY_BANDIT;
        }
        this.switchShot(nextDogfight, flightState);
      } else {
        const candidateList = SHOT_LIST_NORMAL.filter(s => s !== this.currentShotType);
        const nextType = candidateList[(this.shotIndex++) % candidateList.length];
        this.switchShot(nextType, flightState);
      }
    }
  }

  /**
   * Switch into a new cinematic shot and initialize shot-specific vantage points.
   */
  switchShot(newType, flightState = {}) {
    this.lastShotType = this.currentShotType;
    this.currentShotType = newType;
    this.shotTimer = 0;
    this.flybySet = false;
    this.flybyWorldPos.set(0, 0, 0);
    this.flybyTarget = null;
    this.flybyMissile = null;
    this.snapNextFrame = true; // Instant cinematic cut to new camera vantage

    if (newType === CINEMATIC_SHOTS.DYNAMIC_ORBIT_DOLLY) {
      this.orbitAngle = Math.random() * Math.PI * 2;
      this.orbitSpeed = (Math.random() > 0.5 ? 1 : -1) * (0.22 + Math.random() * 0.12);
      this.orbitRadius = 34.0 + Math.random() * 10.0;
    } else if (newType === CINEMATIC_SHOTS.WINGTIP_ACTION) {
      this.wingHardpointIndex = (this.wingHardpointIndex + 1) % 4;
    }
  }

  /**
   * Main camera update hook called each simulation frame.
   * Modifies camera.position, camera.quaternion, camera.up, and camera.fov.
   */
  update({
    dt,
    clockDt = dt,
    camera = this.camera,
    planePos,
    planeQuat,
    aircraftMesh,
    flightState = {},
    queryGroundHeight = this.queryGroundHeight,
    missiles = [],
    targets = [],
    flares = [],
    chaffClouds = [],
    targetViews = null,
  }) {
    if (!camera || !planePos || !planeQuat) return false;
    this.lastCombatMissiles = Array.isArray(missiles) ? missiles : [];
    this.lastCombatTargets = Array.isArray(targets) ? targets : [];
    this.lastCombatFlares = Array.isArray(flares) ? flares : [];
    this.lastCombatChaff = Array.isArray(chaffClouds) ? chaffClouds : [];
    this.lastTargetViews = targetViews ?? null;
    const safeDt = Math.min(2.0, Math.max(0.0001, dt ?? 0.016));
    // Shot pacing follows the caller's clock (replay speed/pause), while camera
    // damping keeps using the real frame delta so it stays responsive.
    const shotDt = Math.min(2.0, Math.max(0, Number.isFinite(clockDt) ? clockDt : safeDt));

    // Calculate frame-to-frame translation delta to eliminate world-space lag stutter
    const planePosDelta = this._planePosDelta.set(0, 0, 0);
    if (this.prevPlanePosInitialized) {
      planePosDelta.copy(planePos).sub(this.prevPlanePos);
    } else {
      this.prevPlanePosInitialized = true;
    }
    this.prevPlanePos.copy(planePos);

    // A fresh rail release cuts to its own three-beat sequence before the
    // routine shot grammar gets a chance to choose a cut.
    this.detectMissileLaunch(missiles, targets, planePos, planeQuat);

    // Evaluate cut and timing
    this.evaluateShotCut(flightState, shotDt);

    // Extract aircraft coordinate axes into scratch vectors
    const forward = this._forward.set(0, 0, -1).applyQuaternion(planeQuat);
    const right = this._right.set(1, 0, 0).applyQuaternion(planeQuat);
    const up = this._up.set(0, 1, 0).applyQuaternion(planeQuat);

    const shotOut = this._shotOut;
    shotOut.targetCamPos.set(0, 0, 0);
    shotOut.targetLook.copy(planePos).addScaledVector(up, 1.2);
    shotOut.targetUp.set(0, 1, 0);
    shotOut.targetFov = 50.0;
    shotOut.isRigidMount = false;
    shotOut.isChasingDolly = false;

    const shotCtx = {
      safeDt,
      planePos,
      forward,
      right,
      up,
      flightState,
      ias: flightState.iasKnots ?? 150,
      gForce: flightState.gForce ?? 1.0,
      rollDeg: flightState.rollDeg ?? 0,
      onGround: Boolean(flightState.onGround),
      queryGroundHeight,
      missiles,
      targets,
    };
    const handler = CINEMATIC_SHOT_HANDLERS[this.currentShotType]
      ?? CINEMATIC_SHOT_HANDLERS[CINEMATIC_SHOTS.COCKPIT_HERO];
    handler(this, shotCtx, shotOut);

    const { targetCamPos, targetLook, targetUp, isRigidMount, isChasingDolly } = shotOut;
    let { targetFov } = shotOut;

    // Ensure targetCamPos is strictly clear of the aircraft fuselage envelope
    this.enforceFuselageClearance(targetCamPos, planePos, planeQuat);

    // Adapt field of view for portrait displays (aspect < 1.0) to prevent tunnel vision
    const aspect = camera.aspect || 1.0;
    if (aspect < 1.0) {
      const baseVFovRad = (targetFov * Math.PI) / 180;
      const hFovRad = 2 * Math.atan(Math.tan(baseVFovRad / 2) * 1.5);
      const vFovRad = 2 * Math.atan(Math.tan(hFovRad / 2) / aspect);
      targetFov = Math.min(105, Math.max(30, (vFovRad * 180) / Math.PI));
    }

    // Kinematics and Position Integration:
    if (!this.initialized || this.snapNextFrame) {
      this.camPos.copy(targetCamPos);
      this.camUp.copy(targetUp);
      this.camFov = targetFov;
      this.camFovInitialized = true;
      this.initialized = true;
      this.snapNextFrame = false;
    } else if (isRigidMount) {
      // Rigid body mounts (wing, cockpit) copy transform directly: ZERO lag or stutter!
      this.camPos.copy(targetCamPos);
      this.camUp.copy(targetUp);
    } else if (isChasingDolly) {
      // Chasing/orbiting dollies carry aircraft translation rigidly, then damp relative angle
      if (this.prevPlanePosInitialized && planePosDelta.lengthSq() < 10000) {
        this.camPos.add(planePosDelta);
      }
      this.camPos.lerp(targetCamPos, 1.0 - Math.exp(-safeDt * 8.0));
      this.camUp.lerp(targetUp, 1.0 - Math.exp(-safeDt * 6.0));
    }

    // Absolute Ground Clearance Safety Guarantee
    const currentGroundH = Math.max(0, queryGroundHeight(this.camPos.x, this.camPos.z));
    if (this.camPos.y < currentGroundH + 1.8) {
      this.camPos.y = currentGroundH + 1.8;
    }

    // Absolute Aircraft Fuselage Clearance Safety Guarantee
    this.enforceFuselageClearance(this.camPos, planePos, planeQuat);

    // Final ground clearance safety check in case radial push went downwards
    const postGroundH = Math.max(0, queryGroundHeight(this.camPos.x, this.camPos.z));
    if (this.camPos.y < postGroundH + 1.8) {
      this.camPos.y = postGroundH + 1.8;
      this.enforceLateralFuselageClearance(this.camPos, planePos, planeQuat);
    }

    // Smooth FOV transition using internal director state (isolated from external clobbering)
    if (camera.fov !== undefined) {
      if (!this.camFovInitialized) {
        this.camFov = targetFov;
        this.camFovInitialized = true;
      } else {
        this.camFov += (targetFov - this.camFov) * (1.0 - Math.exp(-safeDt * 6.0));
      }
      camera.fov = this.camFov;
      if (typeof camera.updateProjectionMatrix === 'function') {
        camera.updateProjectionMatrix();
      }
    }

    // Apply to camera
    camera.position.copy(this.camPos);
    camera.up.copy(isRigidMount ? targetUp : this.camUp);
    camera.lookAt(targetLook);

    return true;
  }
}
