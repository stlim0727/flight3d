const EARTH_RADIUS_M = 6371000;
const DEG_TO_RAD = Math.PI / 180;

function inBounds(bounds, latitude, longitude) {
  if (!bounds || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  return longitude >= bounds.west && longitude <= bounds.east
    && latitude >= bounds.south && latitude <= bounds.north;
}

function haversineDistanceM(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const a = Math.sin(dLat * 0.5) ** 2
    + Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * Math.sin(dLon * 0.5) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

/**
 * Pure declarative state machine for `scenario` addons.
 * Zero DOM / Three.js dependency; returns emitted events on each `update(dt, state)`.
 */
export class AddonScenarioRunner {
  constructor() {
    this.stop();
  }

  start(scenarioDescriptor) {
    if (!scenarioDescriptor || typeof scenarioDescriptor !== 'object') {
      throw new Error('scenario descriptor is required');
    }
    this.scenario = scenarioDescriptor;
    this.status = 'active';
    this.elapsedSec = 0;
    this.objectiveElapsedSec = 0;
    this.objectiveIndex = 0;
    this.completedIds = new Set();
    this.eventHistory = [];
    this.briefing = null;
    this.holdSec = 0;
    this.firedEventIndices = new Set();
    this.prevOnGround = null;
    return this.getState();
  }

  stop() {
    this.scenario = null;
    this.status = 'idle';
    this.elapsedSec = 0;
    this.objectiveElapsedSec = 0;
    this.objectiveIndex = 0;
    this.completedIds = new Set();
    this.eventHistory = [];
    this.briefing = null;
    this.holdSec = 0;
    this.firedEventIndices = new Set();
    this.prevOnGround = null;
  }

  get active() {
    return this.status === 'active' && Boolean(this.scenario);
  }

  get currentObjective() {
    if (!this.scenario) return null;
    return this.scenario.objectives?.[this.objectiveIndex] ?? null;
  }

  getState() {
    return {
      status: this.status,
      scenarioId: this.scenario?.id ?? null,
      packId: this.scenario?.packId ?? null,
      title: this.scenario?.title ?? null,
      elapsedSec: this.elapsedSec,
      objectiveElapsedSec: this.objectiveElapsedSec,
      objectiveIndex: this.objectiveIndex,
      totalObjectives: this.scenario?.objectives?.length ?? 0,
      currentObjective: this.currentObjective,
      completedIds: [...this.completedIds],
      briefing: this.briefing,
    };
  }

  _applyEventAction(event, emitted) {
    if (event.action === 'set-briefing') {
      this.briefing = { textKey: event.textKey ?? null, text: event.text ?? null };
      emitted.push({ type: 'briefing', textKey: event.textKey ?? null, text: event.text ?? null });
    } else if (event.action === 'advance-objective') {
      if (this._suppressAdvance) return;
      const current = this.currentObjective;
      if (current) {
        this.completedIds.add(current.id);
        this.objectiveIndex += 1;
        this.objectiveElapsedSec = 0;
        this.holdSec = 0;
      }
    } else if (event.action === 'complete-scenario') {
      if (this.status === 'active') {
        this.status = 'completed';
        emitted.push({ type: 'complete', scenarioId: this.scenario.id });
      }
    } else if (event.action === 'fail-scenario') {
      if (this.status === 'active') {
        this.status = 'failed';
        emitted.push({ type: 'fail', scenarioId: this.scenario.id, reason: event.reason ?? 'event' });
      }
    }
  }

  _fireMatchingEvents(trigger, { objectiveId = null } = {}, emitted) {
    const events = this.scenario?.events ?? [];
    let consumedUnscopedBriefing = false;
    for (let i = 0; i < events.length; i++) {
      if (this.firedEventIndices.has(i)) continue;
      const event = events[i];
      if (!event || event.trigger !== trigger) continue;
      if (trigger === 'on-objective-complete') {
        if (event.objectiveId && event.objectiveId !== objectiveId) continue;
        if (!event.objectiveId && event.action === 'set-briefing' && consumedUnscopedBriefing) continue;
        // Without explicit objectiveId, match once per completion in declaration order.
        if (!event.objectiveId && event.action === 'complete-scenario'
          && this.objectiveIndex < (this.scenario.objectives?.length ?? 0)) {
          continue;
        }
      }
      if (trigger === 'on-time-elapsed') {
        const afterSec = Number.isFinite(event.afterSec) ? event.afterSec : 0;
        if (this.elapsedSec < afterSec) continue;
      }
      this.firedEventIndices.add(i);
      this._applyEventAction(event, emitted);
      if (trigger === 'on-objective-complete' && !event.objectiveId && event.action === 'set-briefing') {
        consumedUnscopedBriefing = true;
      }
    }
  }

  _isObjectiveMet(objective, dt, telemetry) {
    const lat = telemetry?.latitude;
    const lon = telemetry?.longitude;
    const alt = telemetry?.altitudeM;
    switch (objective.type) {
      case 'reach-waypoint': {
        if (!inBounds(objective.bounds, lat, lon) || !Number.isFinite(alt)) return false;
        const tol = Number.isFinite(objective.altitudeToleranceM) ? objective.altitudeToleranceM : 150;
        return Math.abs(alt - objective.altitudeM) <= tol;
      }
      case 'maintain-altitude-band': {
        const minAlt = Number.isFinite(objective.minAltitudeM) ? objective.minAltitudeM : 0;
        const maxAlt = Number.isFinite(objective.maxAltitudeM) ? objective.maxAltitudeM : Infinity;
        const requiredSec = Number.isFinite(objective.durationSec) ? objective.durationSec : 5;
        if (Number.isFinite(alt) && alt >= minAlt && alt <= maxAlt) {
          this.holdSec += dt;
          return this.holdSec >= requiredSec;
        }
        this.holdSec = 0;
        return false;
      }
      case 'land-at': {
        if (!telemetry?.onGround) return false;
        const maxSpeed = Number.isFinite(objective.maxSpeedMps) ? objective.maxSpeedMps : 5;
        if (Number.isFinite(telemetry.groundSpeedMps) && telemetry.groundSpeedMps > maxSpeed) return false;
        if (objective.bounds) return inBounds(objective.bounds, lat, lon);
        if (objective.airportId) {
          const currentAirport = telemetry?.airportId ?? telemetry?.airportCode ?? null;
          if (!currentAirport || String(currentAirport).toLowerCase() !== String(objective.airportId).toLowerCase()) {
            return false;
          }
        }
        return true;
      }
      case 'land-on-vessel': {
        // Completion is owned by the trusted CarrierLandingMission judge.
        // The runner only consumes its terminal result; it does not re-judge trap physics.
        const judgeResult = telemetry?.carrierTrapResult;
        if (!judgeResult || judgeResult.status !== 'succeeded') return false;
        const judgedVessel = judgeResult.vesselId ?? judgeResult.vessel;
        if (!judgedVessel) return false;
        if (objective.vesselId && judgedVessel !== objective.vesselId
          && judgedVessel !== objective.resolvedVesselId) return false;
        return true;
      }
      case 'photograph-landmark': {
        const landmark = this.scenario?.landmarks?.[objective.landmarkId];
        if (!landmark || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
        const radiusM = Number.isFinite(objective.radiusM) ? objective.radiusM : 1500;
        return haversineDistanceM(lat, lon, landmark.latitude, landmark.longitude) <= radiusM;
      }
      case 'destroy-group': {
        const combat = telemetry?.combat;
        if (!combat) return false;
        if (objective.groupId) {
          if (typeof combat.destroyedGroups?.has === 'function') {
            return combat.destroyedGroups.has(objective.groupId);
          }
          if (Array.isArray(combat.destroyedGroups)) {
            return combat.destroyedGroups.includes(objective.groupId);
          }
          return false;
        }
        return Number.isFinite(combat.remainingHostiles) && combat.remainingHostiles <= 0;
      }
      case 'defend-vessel':
        return telemetry?.raid?.status === 'completed';
      case 'survive': {
        if (telemetry?.crashed) return false;
        const requiredSec = Number.isFinite(objective.durationSec) ? objective.durationSec : 60;
        return this.objectiveElapsedSec >= requiredSec;
      }
      default:
        return false;
    }
  }

  update(dt, telemetry = {}) {
    if (!this.active) return [];
    const events = this._advance(dt, telemetry);
    for (const event of events) this.eventHistory.push({ ...event, timeSec: this.elapsedSec });
    return events;
  }

  _advance(dt, telemetry) {
    const stepDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this.elapsedSec += stepDt;
    this.objectiveElapsedSec += stepDt;
    const emitted = [];

    if (telemetry?.crashed) {
      this.status = 'failed';
      emitted.push({ type: 'fail', scenarioId: this.scenario.id, reason: 'crashed' });
      return emitted;
    }

    if (this.currentObjective?.type === 'defend-vessel' && telemetry.raid?.status === 'failed') {
      this.status = 'failed';
      return [{ type: 'fail', scenarioId: this.scenario.id, reason: 'vessel-lost' }];
    }
    const onGround = Boolean(telemetry?.onGround);
    if (this.prevOnGround === false && onGround) {
      this._fireMatchingEvents('on-touchdown', {}, emitted);
    }
    this.prevOnGround = onGround;

    if (this.status !== 'active') return emitted;
    this._fireMatchingEvents('on-time-elapsed', {}, emitted);
    if (this.status !== 'active') return emitted;

    const objective = this.currentObjective;
    if (objective && this._isObjectiveMet(objective, stepDt, telemetry)) {
      this.completedIds.add(objective.id);
      this.objectiveIndex += 1;
      this.objectiveElapsedSec = 0;
      this.holdSec = 0;
      emitted.push({ type: 'objective-complete', objective });
      this._suppressAdvance = true;
      try {
        this._fireMatchingEvents('on-objective-complete', { objectiveId: objective.id }, emitted);
      } finally {
        this._suppressAdvance = false;
      }
    }

    if (this.status === 'active' && this.objectiveIndex >= (this.scenario.objectives?.length ?? 0)) {
      this.status = 'completed';
      emitted.push({ type: 'complete', scenarioId: this.scenario.id });
    }

    return emitted;
  }
}
