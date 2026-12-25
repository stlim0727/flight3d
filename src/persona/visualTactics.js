// Commands are private to one pilot. No target or partner truth enters the policy.
const wrap = x => Math.atan2(Math.sin(x), Math.cos(x));
const heading = d => Math.atan2(d.x, -d.z);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export function chooseAttack(state, time, contacts, danger, speed) {
  const current = contacts.find(c => c.key === state.target);
  const best = contacts.reduce((a, b) => !a || b.score > a.score ? b : a, null);
  if (danger || speed < 135) {
    state.safeAfter = time + 3;
    state.candidate = null;
    return 'BREAK';
  }
  if (state.safeAfter != null) {
    if (time < state.safeAfter || speed < 150) return 'BREAK';
    if (!best) return 'SEARCH';
    state.safeAfter = null;
    state.target = best.key;
    return 'REENGAGE';
  }
  if (!best) {
    state.candidate = null;
    return 'SEARCH';
  }
  if (!current || best.score > current.score + 0.32) {
    if (state.candidate !== best.key) {
      state.candidate = best.key;
      state.since = time;
    }
    if (!current || time - state.since >= 0.8) {
      const switched = state.target != null && state.target !== best.key;
      state.target = best.key;
      state.candidate = null;
      return switched ? 'SWITCH' : 'PRESS';
    }
  } else state.candidate = null;
  return 'PRESS';
}

export function radioChannel() {
  // A short warning can interrupt a longer request/acknowledgement exchange.
  const boxes = new Map();
  return {
    send(from, to, type, time, data = {}) {
      const message = { from, to, type, sent: time, ready: time + (type === 'WARN' ? 0.6 : 1.4), ...data };
      if (!boxes.has(to)) boxes.set(to, []);
      boxes.get(to).push(message);

    },
    receive(key, time) {
      const queue = boxes.get(key) ?? [];
      boxes.set(key, queue.filter(m => m.ready > time));
      return queue.filter(m => m.ready <= time && time < m.sent + 4);
    },
  };
}

// Only measured tracks enter this controller. The engine owns physical safety.
export function decide(s, self, friends, enemies, messages, time, send, tactic) {
  const command = (mode, course, altitude, bankLimit = 60) => ({
    mode, heading: wrap(course), altitude, speed: 106, bankLimit,
  });
  const ally = key => friends.find(f => f.key === key);
  const weaving = tactic === 'thach-weave';
  const scored = enemies.map(e => {
    const delta = e.position.clone().sub(self.position);
    const angle = wrap(heading(delta) - self.heading);
    const closure = self.velocity.clone().sub(e.velocity).dot(delta.normalize());
    return { ...e, angle, closure, score: Math.cos(angle) + 400 / (200 + e.range) };
  });
  const threatened = f => scored.some(e => {
    const d = e.position.clone().sub(f.position);
    return d.length() < 950 && d.normalize().dot(f.velocity.clone().normalize()) < -0.68
      && d.dot(e.velocity) < -35;
  });
  const mate = ally(s.partner);
  if (mate) s.seen = time;
  if (s.partner && time - s.seen > 3) {
    s.partner = s.plan = null;
    s.cooldown = time + 3;
    if (weaving) return { mode: 'LOST' };
  }
  for (const m of messages) {
    if (m.type === 'WARN') {
      if (!(time < s.warnUntil)) s.escapeLevel = self.position.y;
      s.warnUntil = m.sent + 4;
      const caller = ally(m.from);
      s.escapeSide = caller ? Math.sign(wrap(caller.bearing - self.heading)) || 1 : null;
    }
    if (!weaving || !ally(m.from)) continue;
    if (m.type === 'REQUEST' && time + 1.4 < m.start && time >= s.cooldown && (!s.partner ||
        (s.partner === m.from && !s.plan.agreed && m.from < self.key))) {
      s.partner = m.from;
      s.seen = time;
      s.plan = { start: m.start, side: -m.side, support: false, agreed: true };
      send(m.from, 'ACK', { start: m.start });
    }
    if (m.type === 'ACK' && s.partner === m.from && s.plan?.start === m.start && time < m.start)
      s.plan.agreed = true;
  }
  const danger = friends.filter(threatened).sort((a, b) => a.range - b.range);
  if (danger.length && time >= s.nextWarn) {
    send(danger[0].key, 'WARN');
    s.nextWarn = time + 3;
  }
  if (tactic === 'visual-engage') {
    const threat = scored.find(e => {
      if (e.key === s.target || e.range > 850 || e.closure < 60) return false;
      const d = e.position.clone().sub(self.position);
      const relative = e.velocity.clone().sub(self.velocity);
      const closest = -d.dot(relative) / Math.max(1, relative.lengthSq());
      const incoming = e.velocity.dot(d) < -20 * e.range;
      return incoming && closest > 0 && closest < 5 && d.addScaledVector(relative, closest).length() < 330;
    });
    const action = chooseAttack(s, time, scored, threat || time < s.warnUntil, self.iasKnots);
    if (action === 'BREAK') {
      if (s.last !== 'BREAK') {
        s.escape = self.heading - Math.sign(threat?.angle || 1) * 1.35;
        for (const f of friends) send(f.key, 'BREAK');
      }
      return { ...command(action, s.escape, self.position.y, self.iasKnots < 135 ? 15 : 55),
        target: null, reason: threat ? 'closing-contact' : time < s.warnUntil ? 'warning' : 'recovery' };
    }
    return { mode: action, target: action === 'SEARCH' ? null : s.target };
  }
  if (!weaving) return { mode: 'STOCK' };
  const cover = danger.find(f => f.range > 500 && f.range < 2000);
  if (!s.plan && cover && time >= s.cooldown) {
    s.partner = cover.key;
    s.seen = time;
    const side = Math.sign(wrap(cover.bearing - self.heading)) || 1;
    s.plan = { start: time + 3.6, side, support: true, agreed: false };
    send(cover.key, 'REQUEST', { start: s.plan.start, side });
  }
  const plan = s.plan;
  if (plan) {
    const t = time - plan.start;
    if ((t >= 0 && !plan.agreed) || t >= 20 || self.iasKnots < 135) {
      s.plan = s.partner = null;
      s.cooldown = time + 2;
      return { mode: t >= 20 ? 'RESET' : 'ABORT' };
    }
    plan.course ??= self.heading;
    plan.level ??= !plan.support && time < s.warnUntil ? s.escapeLevel : self.position.y;
    const alt = plan.level + (plan.support ? -120 : 100);
    const turn = mode => ({ ...command(mode, plan.course + plan.side * 1.35, alt),
      speed: plan.support ? 94 : 106 });
    // The warned fighter can evade immediately while its reply is in flight.
    if (t < 0 && plan.support) return turn('PREPARE');
    if (t < 0) return command('EVADE', plan.course + plan.side * 1.1, alt);
    // Recompute the estimated passing time from independent optical measurements.
    if (mate && !plan.passed) {
      const d = mate.position.clone().sub(self.position);
      const dv = mate.velocity.clone().sub(self.velocity);
      const approach = -d.dot(dv) / Math.max(1, dv.lengthSq());
      if (approach > 0 && approach < 4) {
        const nearest = d.addScaledVector(dv, approach);
        if (nearest.length() < 55 && Math.abs(mate.position.y - self.position.y) < 40) {
          s.plan = s.partner = null;
          s.cooldown = time + 3;
          return command('ABORT', plan.course, alt);
        }
      }
      if (t > 4 && wrap(mate.bearing - plan.course) * plan.side < 0) plan.passed = time;
    }
    if (t < 16 && (!plan.passed || time - plan.passed < 3)) {
      const shot = plan.support && t > 1 && scored.filter(e => e.range < 1000 && Math.abs(e.angle) < 1.7)
        .sort((a, b) => b.score - a.score)[0];
      if (shot) return { mode: 'SUPPORT', target: shot.key };
      return turn('CROSS');
    }
    return command('EXTEND', plan.course, alt);
  }
  if (time < s.warnUntil) return command('EVADE', self.heading + (s.escapeSide ?? 1), s.escapeLevel + 100);
  const wing = friends.filter(f => Math.abs(wrap(f.bearing - self.heading)) > 0.8)
    .sort((a, b) => a.range - b.range)[0];
  if (wing && !scored.length) {
    const error = clamp((wing.range - 1450) / 1450, -0.45, 0.45);
    return command('SPREAD', s.course + Math.sign(wrap(wing.bearing - self.heading)) * error, s.level, 35);
  }
  return { mode: 'WATCH' };
}
