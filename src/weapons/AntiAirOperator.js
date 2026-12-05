import * as THREE from 'three';
import { Atmosphere } from '../physics/Atmosphere.js';

const GRAVITY = 9.80665;
const FORWARD = new THREE.Vector3(0, 0, -1);
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const ZERO = new THREE.Vector3();

function noise(seed, sample, slot) {
  let bits = Math.imul(seed ^ sample, 1597334677) ^ Math.imul(slot, 3812015801);
  bits = Math.imul(bits ^ (bits >>> 16), 2246822519);
  return ((bits ^ (bits >>> 13)) >>> 0) / 0xffffffff * 2 - 1;
}

/** Autonomous deck gunner: acquires, tracks and leads one airborne target. */
export class AntiAirOperator {
  constructor({
    reactionSec = 0.35,
    slewDegPerSec = 70,
    aimErrorDeg = 0.6,
    acceptanceDeg = 2.5,
    seed = 0,
  } = {}) {
    Object.assign(this, { reactionSec, slewDegPerSec, aimErrorDeg, acceptanceDeg, seed });
    this.targetId = null;
    this.targetSince = -Infinity;
    this.forward = new THREE.Vector3(0, 0, -1);
    this.aimErrorNowDeg = 180;
    this.rangeM = 0;
    this.timeOfFlightSec = 0;
    this._solution = new THREE.Vector3();
    this._candidate = new THREE.Vector3();
    this._predicted = new THREE.Vector3();
    this._relative = new THREE.Vector3();
    this._desired = new THREE.Vector3();
    this._clean = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
  }

  release() {
    this.targetId = null;
    this.targetSince = -Infinity;
    this.aimErrorNowDeg = 180;
    this.rangeM = 0;
  }

  acquire(target, elapsed) {
    const id = String(target.id ?? target.callsign ?? '');
    if (this.targetId === id) return id;
    this.targetId = id;
    this.targetSince = elapsed;
    this.aimErrorNowDeg = 180;
    return id;
  }

  solution(muzzle, target, shipVelocity, gun) {
    const targetVelocity = target.velocity ?? ZERO;
    this._relative.copy(targetVelocity).sub(shipVelocity);
    this.rangeM = muzzle.distanceTo(target.position);
    const density = Atmosphere.getConditions(muzzle.y).density;
    const radiusM = gun.projectileDiameterM / 2;
    const dragK = 0.5 * density * gun.dragCoefficient * Math.PI * radiusM * radiusM
      / gun.projectileMassKg;
    if (!Number.isFinite(dragK) || dragK < 0) {
      this.timeOfFlightSec = 0;
      return null;
    }
    const lifeSeconds = Number.isFinite(gun.lifeSeconds) ? gun.lifeSeconds : Infinity;
    const flightTime = distance => dragK > 1e-9
      ? Math.expm1(dragK * distance) / (dragK * gun.muzzleVelocityMps)
      : distance / gun.muzzleVelocityMps;
    let timeOfFlight = flightTime(this.rangeM);
    for (let iteration = 0; iteration < 3; iteration++) {
      if (!Number.isFinite(timeOfFlight) || timeOfFlight > lifeSeconds) {
        this.timeOfFlightSec = 0;
        return null;
      }
      this._predicted.copy(target.position).addScaledVector(this._relative, timeOfFlight);
      const predictedRange = muzzle.distanceTo(this._predicted);
      if (predictedRange < 1) break;
      timeOfFlight = flightTime(predictedRange);
    }
    if (!Number.isFinite(timeOfFlight) || timeOfFlight > lifeSeconds) {
      this.timeOfFlightSec = 0;
      return null;
    }
    this._candidate.copy(target.position)
      .addScaledVector(this._relative, timeOfFlight);
    this._candidate.y += 0.5 * GRAVITY * gun.gravityScale * timeOfFlight * timeOfFlight;
    if (![this._candidate.x, this._candidate.y, this._candidate.z].every(Number.isFinite)) {
      this.timeOfFlightSec = 0;
      return null;
    }
    this._solution.copy(this._candidate);
    this.timeOfFlightSec = timeOfFlight;
    return { point: this._solution, rangeM: this.rangeM, timeOfFlight };
  }

  track(muzzle, target, shipVelocity, elapsed, dt, gun) {
    const id = this.acquire(target, elapsed);
    const aim = this.solution(muzzle, target, shipVelocity, gun);
    if (!aim) {
      this.aimErrorNowDeg = 180;
      this.rangeM = 0;
      return { id, direction: this.forward, aim: null, aimErrorDeg: 180 };
    }
    this._clean.copy(this._solution).sub(muzzle).normalize();
    this._desired.copy(this._clean);
    const sample = Math.floor(elapsed * 2);
    const errorRad = THREE.MathUtils.degToRad(this.aimErrorDeg);
    this._right.crossVectors(this._clean, WORLD_UP);
    if (this._right.lengthSq() < 1e-9) this._right.set(1, 0, 0);
    this._right.normalize();
    this._up.crossVectors(this._right, this._clean).normalize();
    this._desired.addScaledVector(this._right, noise(this.seed, sample, 1) * errorRad);
    this._desired.addScaledVector(this._up, noise(this.seed, sample, 2) * errorRad).normalize();
    const angle = this.forward.angleTo(this._desired);
    const maxStep = THREE.MathUtils.degToRad(this.slewDegPerSec) * dt;
    this.forward.lerp(this._desired, angle > 1e-6 ? Math.min(1, maxStep / angle) : 1).normalize();
    this.aimErrorNowDeg = THREE.MathUtils.radToDeg(this.forward.angleTo(this._clean));
    return { id, direction: this.forward, aim, aimErrorDeg: this.aimErrorNowDeg };
  }

  ready(elapsed, nextBurstSec, rangeM, maxRangeM) {
    return elapsed + 1e-9 >= nextBurstSec
      && elapsed >= this.targetSince + this.reactionSec
      && this.aimErrorNowDeg <= this.acceptanceDeg
      && rangeM <= maxRangeM;
  }
}

export function headingPitchOf(direction) {
  return {
    headingDeg: (THREE.MathUtils.radToDeg(Math.atan2(direction.x, -direction.z)) + 360) % 360,
    pitchDeg: THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1))),
  };
}

export function aimQuaternion(direction) {
  return new THREE.Quaternion().setFromUnitVectors(FORWARD, direction);
}
