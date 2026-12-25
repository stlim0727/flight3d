import { SquadronDogfightPilot } from './SquadronDogfight.js';
import { decide } from './visualTactics.js';

// Only opt-in formations use this pilot. The ordinary pilot still owns the
// sight, trigger, flight limits, and noisy optical measurements.
export class VisualFighterPilot extends SquadronDogfightPilot {
  constructor(radio, ...args) {
    super(...args);
    this.lookout = new SquadronDogfightPilot(...args);
    this.radio = radio;
    this.state = { course: this.course, level: this.altitude, cooldown: 0, nextWarn: 0 };
    this.events = [];
  }

  observe(self, aircraft, time, sample) {
    const previous = this.lastContact;
    const allies = aircraft.filter(a => a.faction === self.faction && a.key !== self.key && !a.isPlayer);
    this.lookout.observe({ ...self, faction: null }, allies, time, sample);
    super.observe(self, aircraft, time, sample);
    const visible = sensor => [...sensor.tracks.values()].filter(t => t.confirmed && t.sample === sample);
    const friends = visible(this.lookout);
    const enemies = visible(this);
    const messages = this.radio.receive(self.key, time);
    const send = (to, type, data) => {
      if (!friends.some(f => f.key === to)) return;
      this.radio.send(self.key, to, type, time, data);
      this.events.push({ time, key: self.key, to, tx: type });
      this.lastRadio = { time, label: 'TX ' + type };
    };
    const decision = self.canFight
      ? decide(this.state, self, friends, enemies, messages, time, send, this.profile.visualTactic)
      : { mode: 'WITHDRAW' };
    if ('target' in decision) {
      const selected = enemies.find(e => e.key === decision.target);
      if (previous?.key !== selected?.key) {
        this.sightSince = this.solutionSince = -Infinity;
        this.sightError = null;
        this.shotUntil = time;
        this.firstPassUntil = -Infinity;
      }
      this.contact = selected ?? null;
      this.lastContact = selected ?? previous;
      this.fresh = !!selected;
    }
    if (time - this.lastContact?.seen > this.profile.perception.contactTtlSec) this.lastContact = null;
    const transition = this.state.last !== decision.mode;
    if (transition || messages.length) {
      this.events.push({ time, key: self.key, mode: decision.mode, transition, reason: decision.reason,
        target: this.contact?.key, friends: friends.map(t => t.key), enemies: enemies.map(t => t.key),
        rx: messages.map(m => m.type) });
    }
    if (messages.length) this.lastRadio = { time, label: 'RX ' + messages.at(-1).type };
    if (this.events.length > 100) this.events.splice(0, this.events.length - 100);
    this.status = [decision.mode, time - this.lastRadio?.time < 3 && this.lastRadio.label].filter(Boolean).join(' · ');
    this.state.last = decision.mode;
    this.decision = decision;
  }

  guidance(self, leader, time, sight) {
    if (this.decision.heading != null) {
      this.mode = this.decision.mode;
      return this.decision;
    }
    const command = super.guidance(self, null, time, sight);
    if (this.decision.mode === 'SUPPORT' && command.aim && this.fresh) {
      // Anticipate the crossing during roll-in. The sight and trigger still
      // use the current optical solution, never this steering prediction.
      const { position, velocity, range } = this.contact;
      const lead = position.clone().sub(self.position).addScaledVector(velocity, Math.min(3, range / 180));
      command.heading = Math.atan2(lead.x, -lead.z);
      command.altitude = position.y + velocity.y * Math.min(3, range / 160);
      command.speed = 94;
    }
    return command;
  }
}
