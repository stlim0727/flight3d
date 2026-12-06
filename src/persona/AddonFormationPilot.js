import { Euler } from 'three';
import { validateFormationPilotCommand } from '../addons/runtime/formationPilotProgram.js';
import { resolveFormationReference } from './SquadronBomber.js';

const xyz = ({ x, y, z }) => ({ x, y, z });

export class AddonFormationPilot {
  constructor(instantiate, formation, slot, seed, course, altitude, speed) {
    this.create = instantiate;
    this.descriptor = { kind: 'formation-pilot', abiVersion: 1, aircraftId: formation.aircraftId,
      role: formation.pilotKind ?? (formation.task === 'strike' ? 'bomber' : 'dogfight'),
      slot, count: formation.count ?? 4, course, altitude, speed };
    this.seed = seed;
    this.strike = formation.strikeTarget ?? null;
    this.attitude = new Euler();
    this.reset();
  }

  reset() {
    this.dispose();
    this.vm = this.create(this.descriptor, this.seed);
    this.mode = this.strike ? 'ingress' : 'formation';
    this.releasedAt = null;
    this.release = false;
    this.reference = null;
    this.error = null;
  }

  dispose() {
    const vm = this.vm;
    this.vm = null;
    try { vm?.dispose(); } catch { /* Guest cleanup cannot prevent host teardown. */ }
  }

  sample(target, targets, world, sample, time) {
    const { flight, position, velocity, quaternion } = target;
    this.release = false;
    if (flight.pilotPhysiology.isGLOC) return null;
    if (!this.vm) return this.recoveryCommand(target);
    const vessels = world.formationPilotVessels ?? world.vessels;
    this.reference = resolveFormationReference(this.strike, vessels, targets);
    const vessel = this.strike?.kind === 'vessel' && vessels?.find(item => item.id === this.strike.id);
    let closest = null;
    let distanceSq = 8000 ** 2;
    const consider = (other, faction) => {
      const distance = position.distanceToSquared(other.position);
      if (distance >= distanceSq) return;
      distanceSq = distance;
      closest = { position: xyz(other.position), velocity: xyz(other.velocity), faction };
    };
    for (const other of targets) {
      if (other !== target && other.alive) consider(other, other.faction);
    }
    if (world.active && world.position && world.velocity) consider(world, world.playerFaction ?? 'friendly');
    const { x, y, z } = this.attitude.setFromQuaternion(quaternion, 'YXZ');
    try {
      const { command } = this.vm.step(sample, {
        timeSec: time, phase: this.mode, payloadAvailable: this.releasedAt === null && Boolean(this.strike),
        own: {
          position: xyz(position), velocity: xyz(velocity), angularVelocity: xyz(flight.angularVelocity),
          heading: -y, pitch: x, bank: -z, alpha: flight.aero.alpha, beta: flight.aero.beta,
          quaternion: { ...xyz(quaternion), w: quaternion.w },
          fireDetected: Boolean(target.localizedDamage?.burning),
          clearanceM: position.y - (world.terrainHeight?.(position.x, position.z) ?? 0),
        },
        reference: this.reference ? {
          position: xyz(this.reference),
          velocity: vessel?.velocity ? xyz(vessel.velocity) : null,
        } : null,
        nearestTraffic: closest,
      }, { checkpoint: false });
      const proposal = validateFormationPilotCommand(command);
      if (this.releasedAt === null) this.mode = proposal.phase ?? this.mode;
      this.release = proposal.release && this.descriptor.role === 'bomber';
      return proposal;
    } catch (error) {
      this.error = error.message;
      if (this.releasedAt === null) this.mode = 'fault';
      this.dispose();
      return this.recoveryCommand(target);
    }
  }
  recoveryCommand({ flight, position }) {
    const { course, altitude, speed } = this.descriptor;
    return { controls: flight.computeGuidance(course, Math.max(position.y, altitude), speed), equipment: null };
  }
}
