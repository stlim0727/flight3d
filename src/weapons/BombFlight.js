import { Vector3 } from 'three';

const GRAVITY = 9.80665;
const GAME_DRAG_PER_METER = 0.001;
const DEFAULT_MOUNT = [0, -1, 0];

export class BombFlight {
  constructor(aircraft, spec) {
    this.position = new Vector3(...(spec?.mount ?? DEFAULT_MOUNT))
      .applyQuaternion(aircraft.quaternion).add(aircraft.position);
    this.velocity = aircraft.velocity.clone();
    this.forward = new Vector3(0, 0, -1).applyQuaternion(aircraft.quaternion);
  }

  /** Step in world meters and seconds. Return the first surface contact. */
  step(dt, terrainHeight, waterHeight) {
    const start = this.position.clone();
    const height = (x, z) => Math.max(terrainHeight?.(x, z) ?? 0, waterHeight?.(x, z) ?? -Infinity);
    const clearance = point => point.y - height(point.x, point.z);
    const initialVelocity = this.velocity.clone();
    // Gravity at the midpoint of the drag update gives a continuous,
    // unpowered descent. The drag coefficient is shared gameplay tuning.
    this.velocity.y -= GRAVITY * dt * 0.5;
    this.velocity.multiplyScalar(1 / (1 + GAME_DRAG_PER_METER * this.velocity.length() * dt));
    this.velocity.y -= GRAVITY * dt * 0.5;
    this.position.addScaledVector(initialVelocity, dt * 0.5).addScaledVector(this.velocity, dt * 0.5);
    if (clearance(this.position) > 0) return null;

    const end = this.position.clone();
    let low = 0;
    let high = 1;
    if (clearance(start) > 0) {
      for (let i = 0; i < 10; i++) {
        const mid = (low + high) * 0.5;
        if (clearance(this.position.lerpVectors(start, end, mid)) > 0) low = mid;
        else high = mid;
      }
    } else {
      high = 0;
    }
    this.position.lerpVectors(start, end, high);
    this.position.y = height(this.position.x, this.position.z);
    this.velocity.lerp(initialVelocity, 1 - high);
    return this.position;
  }
}
