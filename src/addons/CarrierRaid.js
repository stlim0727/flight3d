// Two-second board turns. Cards carry game points, never firing solutions.
const TURN_SECONDS = 2;
// A staged defender leaves its deck spot and rolls this many turns before it flies.
const ROLL_TURNS = 2;
const finalPhases = new Set(['intercepted', 'withdrawn', 'returned']);

export class CarrierRaid {
  constructor(rules, defenderCount, { launchOnly = false } = {}) {
    this.rules = rules;
    this.launchOnly = launchOnly;
    this.turn = 0;
    this.fraction = 0;
    this.randomState = rules.seed;
    this.integrity = rules.integrity;
    this.status = 'active';
    this.queue = rules.launchMode === 'staged' ? defenderCount : 0;
    this.launched = defenderCount - this.queue;
    this.nextLaunch = 1;
    this.launching = null;
    this.closedUntil = 0;
    this.cover = 2;
    this.coverOrdered = false;
    this.defenders = this.launched;
    this.escorts = 0;
    this.log = [];
    this.attackers = Array.from({ length: launchOnly ? 0 : rules.attackers }, (_, i) => ({
      id: `${rules.attackerIdPrefix ?? 'attacker'}-${i + 1}`, index: i,
      entry: rules.approachTurns ? rules.approachTurns + Math.floor(i / 4) : 1 + i * 3,
      phase: 'waiting', payload: true,
    }));
    this.stations = Array.from({ length: 8 }, (_, i) => ({
      id: 'station-' + (i + 1), ready: 0, charges: 2, disabled: false,
    }));
    this.tokens = [];
  }

  draw(sides) {
    this.randomState = (Math.imul(this.randomState, 1664525) + 1013904223) >>> 0;
    return Math.floor(this.randomState / 4294967296 * sides);
  }

  orderCover() {
    if (this.launchOnly || this.status !== 'active' || this.coverOrdered || !this.cover) return false;
    this.coverOrdered = true;
    return true;
  }

  record(cause, source, target, faction) {
    this.log.push({ turn: this.turn, cause, source, target, faction });
  }

  advance(dt, readRoster, launch) {
    if (this.status !== 'active' || !Number.isFinite(dt) || dt <= 0) return;
    this.fraction += dt;
    while (this.fraction + 1e-9 >= TURN_SECONDS && this.status === 'active') {
      this.fraction = Math.max(0, this.fraction - TURN_SECONDS);
      this.turn++;
      const roster = readRoster();
      if (!roster.vessel) {
        this.status = 'failed';
        this.record('vessel-lost', 'raid', this.rules.vesselId, 'hostile');
        break;
      }
      // One aircraft rolls at a time. Closures and deck traffic hold the next one
      // at the start line, never a run already under way; it rolls on the turn the
      // bow clears. A handoff the bow cannot take retries the next turn.
      if (this.launching && this.turn >= this.launching.dueTurn && launch(roster.vessel, this.launching.index)) {
        this.launched++;
        this.launching = null;
        this.nextLaunch = this.turn;
        this.record('launch', this.rules.vesselId, 'defender-' + this.launched, 'friendly');
      }
      if (!this.launching && this.queue && this.turn >= Math.max(this.nextLaunch, this.closedUntil)
        && !roster.deckBusy) {
        this.queue--;
        this.launching = { index: this.launched, startTurn: this.turn, dueTurn: this.turn + ROLL_TURNS };
      }
      this.defenders = roster.defenders.length;
      this.escorts = roster.escorts.length;
      for (const attacker of this.attackers) this.playAttacker(attacker, roster);
      for (const token of this.tokens) {
        if (!token.result && this.turn >= token.due) this.resolveToken(token);
      }
      if (!this.integrity) this.status = 'failed';
      else if (!this.launchOnly && this.attackers.every(a => finalPhases.has(a.phase)) && this.tokens.every(t => t.result)) {
        this.status = 'completed';
      }
    }
  }

  playAttacker(a, roster) {
    if (finalPhases.has(a.phase)) return;
    const age = this.turn - a.entry;
    a.displayAge = age;
    if (age === 0) a.phase = 'inbound';
    if (age === 3) {
      const defender = roster.defenders[a.index % Math.max(1, this.defenders)];
      const escorted = this.escorts > a.index % this.rules.attackers;
      if (defender && (this.coverOrdered || this.draw(6) < (escorted ? 1 : 3))) {
        if (this.coverOrdered) {
          this.cover--;
          this.coverOrdered = false;
        }
        a.phase = 'withdrawn';
        a.payload = false;
        this.record('turned-back', defender, a.id, 'friendly');
        return;
      }
      a.phase = 'committed';
    }
    if (age === 4) {
      // Each board square has two stations; the second can take an unavailable station's turn.
      const first = a.index % 4;
      const station = [this.stations[first], this.stations[first + 4]]
        .find(s => !s.disabled && s.ready <= this.turn);
      if (station && !roster.deckBusy && this.turn >= this.closedUntil) {
        station.charges--;
        station.ready = this.turn + (station.charges ? 2 : 9);
        if (!station.charges) station.charges = 2;
        this.tokens.push({ kind: 'guard', source: station.id, target: a.id, due: this.turn + 1,
          created: this.turn, success: this.draw(4) === 0, result: null });
        this.record('guard-played', station.id, a.id, 'friendly');
      }
    }
    if (age === 7 && a.payload) {
      a.payload = false;
      a.phase = 'leaving';
      this.tokens.push({ kind: 'payload', source: a.id, target: this.rules.vesselId,
        created: this.turn, due: this.turn + 2, success: this.draw(3) !== 0, result: null });
      this.record('released', a.id, this.rules.vesselId, 'hostile');
    }
    if (age >= 11) a.phase = 'returned';
  }

  resolveToken(token) {
    if (token.kind === 'guard') {
      const a = this.attackers.find(a => a.id === token.target);
      token.result = token.success && a.phase === 'committed' ? 'intercepted' : 'miss';
      if (token.result === 'intercepted') { a.phase = 'intercepted'; a.payload = false; }
    } else {
      token.result = token.success ? 'deck-hit' : 'splash';
      if (token.success) {
        this.integrity = Math.max(0, this.integrity - 1);
        this.closedUntil = this.turn + 3;
        const station = this.stations.find(s => !s.disabled);
        if (station) station.disabled = true;
      }
    }
    this.record(token.result, token.source, token.target, token.kind === 'guard' ? 'friendly' : 'hostile');
  }

  attackerDisplayPose(attacker, vessel) {
    const age = this.status === 'active' && !finalPhases.has(attacker.phase)
      ? this.turn + this.fraction / TURN_SECONDS - attacker.entry
      : attacker.displayAge ?? this.turn - attacker.entry;
    const lane = (attacker.index % 4 - 1.5) * 31;
    const x = (age - 7) * 185;
    const height = age < 3 ? 900 : age <= 7 ? 900 - (age - 3) * 150 : 300 + (age - 7) * 80;
    const { x: worldX, z } = vessel.localToWorldXZ(lane, x);
    return { x: worldX, y: vessel.position.y + height, z, headingDeg: (vessel.headingDeg + 180) % 360 };
  }

  observation(vessel) {
    return {
      vesselId: this.rules.vesselId, turn: this.turn, progress: this.fraction / TURN_SECONDS,
      status: this.status, integrity: this.integrity, maxIntegrity: this.rules.integrity,
      defenders: this.defenders, escorts: this.escorts, queued: this.queue,
      launching: this.launching && { ...this.launching },
      deckClosed: this.turn < this.closedUntil, cover: this.cover, coverOrdered: this.coverOrdered,
      attackers: this.attackers.map(attacker => {
        const { id, index, entry, phase } = attacker;
        return { id, index, entry, phase, ...(this.rules.approachTurns && vessel
          ? { pose: this.attackerDisplayPose(attacker, vessel) } : {}) };
      }),
      tokens: this.tokens.map(({ kind, target, source, created, due, result, success }) =>
        ({ kind, target, source, created, due, result, deckSquare: kind === 'payload' && success })),
    };
  }

  report() {
    if (this.launchOnly) return this.launched + ' launched · ' + this.defenders + ' defenders · ' + this.escorts + ' escorts';
    const count = cause => this.log.filter(e => e.cause === cause).length;
    return 'Hull ' + this.integrity + '/' + this.rules.integrity + ' · ' + count('intercepted') +
      ' intercepted · ' + count('turned-back') + ' withdrew · ' + count('deck-hit') +
      ' deck hits · ' + count('splash') + ' splashes · ' + this.defenders + ' defenders · ' + this.escorts + ' escorts';
  }
}
