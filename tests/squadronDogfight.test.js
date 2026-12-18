import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { SquadronDogfightPilot, canFightDogfight } from '../src/persona/SquadronDogfight.js';

const profile = {
  aircraftId: 'f6f-hellcat',
  stallSpeedKnots: 84,
  reactionSec: { nominal: 0.5, startleMaximum: 1.2 },
  perception: { opticalRangeM: 5000, opticalBearingErrorDeg: 3, contactTtlSec: 1.2 },
  control: { bankLimitDeg: 60, loadLimitG: 7, pitchRateLimitDegS: 20, smoothSeconds: 0.2, vibrationRms: 0.04 },
  guidance: {
    pursuitSpeedOffsetMps: 12, searchSpeedOffsetMps: 0, cruiseStallFactor: 0, closingStallFactor: 1.8,
    extension: { stallFactor: 1.55, lostContactRangeM: 1000, durationSec: 5, speedOffsetMps: 18, bankLimitDeg: 25 },
  },
};
const makePilot = () => new SquadronDogfightPilot(profile, 1, 37, 0, 1800, 100, new Vector3(45, 0, 35));
const makePlane = (key, faction, z) => ({
  key, faction, alive: true, position: new Vector3(0, 1800, z),
  velocity: new Vector3(0, 0, -100), quaternion: new Quaternion(), heading: 0, iasKnots: 190,
});

test('a fruitless raid pursuit rejoins for one turn and can reacquire its assignment', () => {
  const pilot = makePilot();
  const self = { ...makePlane(1, 'friendly', 0), canFight: true };
  pilot.fresh = true;
  pilot.contact = { key: 2 };
  assert.equal(pilot.raidRegroup(self, null, 1), null);
  assert.equal(pilot.raidRegroup(self, null, 8), null);
  assert.equal(pilot.raidRegroup(self, null, 15).heading, pilot.course);
  assert.equal(pilot.mode, 'rejoin');
  assert.ok(pilot.raidRegroup(self, null, 19));
  assert.equal(pilot.raidRegroup(self, null, 20), null);
  pilot.contact = { key: 3 };
  assert.equal(pilot.raidRegroup(self, null, 32), null);
});

test('intercept fighters are exempt from the raid regroup timer', () => {
  const pilot = makePilot();
  const self = { ...makePlane(1, 'friendly', 0), canFight: true };
  pilot.intercept = true;
  pilot.fresh = true;
  pilot.contact = { key: 2 };
  // Past the 12 s chase threshold that would normally trigger a rejoin.
  assert.equal(pilot.raidRegroup(self, null, 15), null);
  assert.equal(pilot.raidRegroup(self, null, 19), null);
  assert.equal(pilot.mode, 'formation', 'no rejoin mode is entered');
  assert.equal(pilot.regroupUntil ?? 0, 0, 'no regroup timer is armed');
});

test('visual tracks need acquisition time, expire, and are reacquired without hidden target data', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const enemy = makePlane(2, 'hostile', -7000);
  const sample = tick => pilot.observe(self, [self, enemy], tick * 0.2, tick);

  sample(0);
  assert.equal(pilot.tracks.size, 0);
  enemy.position.z = -400;
  sample(1);
  assert.equal(pilot.contact, null);
  for (let tick = 2; tick <= 8; tick++) sample(tick);
  assert.ok(pilot.fresh);
  assert.notEqual(pilot.contact.position.z, enemy.position.z);

  enemy.position.z = 400;
  sample(9);
  assert.equal(pilot.fresh, false);
  assert.ok(pilot.contact);
  assert.equal(pilot.trigger(self, [self], new Vector3(0, 0, -400), 1.8), false);
  for (let tick = 10; tick <= 16; tick++) sample(tick);
  assert.equal(pilot.contact, null);
  assert.equal(pilot.tracks.size, 0);
  pilot.guidance(self, null, 3.2);
  assert.equal(pilot.mode, 'search');

  enemy.position.z = -400;
  sample(17);
  assert.equal(pilot.fresh, false);
  for (let tick = 18; tick <= 24; tick++) sample(tick);
  assert.ok(pilot.fresh);
});

test('a delayed call prompts wingman support without giving it firing authority', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  pilot.receiveCall(4, { ready: 1.3, expires: 4.3, observedAt: 0, position: new Vector3(500, 1800, -500), velocity: new Vector3() });
  assert.equal(pilot.guidance(self, null, 1.2).heading, 0);
  assert.equal(pilot.guidance(self, null, 1.4).heading, Math.PI / 4);
  assert.equal(pilot.mode, 'support');
  assert.equal(pilot.trigger(self, [self], new Vector3(0, 0, -400), 1.4), false);
  pilot.guidance(self, null, 4.4);
  assert.equal(pilot.mode, 'search');
});

test('a friendly crossing the line of fire holds the burst even with visual contact', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const enemy = makePlane(2, 'hostile', -400);
  const wingman = makePlane(3, 'friendly', -200);
  for (let tick = 0; tick <= 7; tick++) pilot.observe(self, [self, enemy, wingman], tick * 0.2, tick);
  const aim = new Vector3(0, 0, -400);
  assert.equal(pilot.trigger(self, [self, enemy, wingman], aim, 1.4), false);
  wingman.position.x = 150;
  assert.equal(pilot.trigger(self, [self, enemy, wingman], aim, 1.4), true);
  assert.equal(pilot.trigger(self, [self, enemy, wingman], aim, 1.8), false);
});

test('a Hellcat extends, turns back to its last sighting, and attacks after reacquiring', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const enemy = makePlane(2, 'hostile', -400);
  const sample = tick => pilot.observe(self, [self, enemy], tick * 0.2, tick);
  for (let tick = 0; tick <= 7; tick++) sample(tick);
  assert.ok(pilot.guidance(self, null, 1.4).aim);

  self.position.z = -550;
  sample(8);
  assert.equal(pilot.guidance(self, null, 1.6).aim, undefined);
  assert.equal(pilot.mode, 'extend');

  self.position.z = -1700;
  enemy.position.x = 8000;
  sample(80);
  const search = pilot.guidance(self, null, 16);
  assert.equal(pilot.mode, 'search');
  assert.ok(Math.cos(search.heading) < 0, 'the search turns back toward the recorded encounter');
  assert.equal(search.aim, undefined);

  self.heading = Math.PI;
  enemy.position.set(0, 1800, -1200);
  for (let tick = 81; tick <= 89; tick++) sample(tick);
  assert.equal(pilot.guidance(self, null, 17.8).aim?.z > 0, true);
  assert.equal(pilot.mode, 'engage');
});

test('a wingman follows a newer radio position while searching for a lost contact', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const enemy = makePlane(2, 'hostile', -1400);
  for (let tick = 0; tick <= 7; tick++) pilot.observe(self, [self, enemy], tick * 0.2, tick);
  assert.ok(pilot.guidance(self, null, 1.4).aim);
  pilot.observe(self, [self], 3, 15);

  const position = new Vector3(1000, 1900, -1000);
  pilot.call = { ready: 3.5, expires: 6.5, observedAt: 2.2, position, velocity: new Vector3() };
  pilot.guidance(self, null, 3.4);
  assert.equal(pilot.mode, 'search');
  const support = pilot.guidance(self, null, 3.6);
  assert.equal(pilot.mode, 'support');
  assert.equal(support.heading, Math.PI / 4);
  assert.equal(support.altitude, 1900);
  assert.equal(support.aim, undefined);

  pilot.call.observedAt = 1;
  pilot.guidance(self, null, 3.8);
  assert.equal(pilot.mode, 'search');

  pilot.call.observedAt = 2.2;
  pilot.guidance(self, null, 6.5);
  assert.equal(pilot.mode, 'search');
});

test('a delayed second report preserves the first report until delivery', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const first = { ready: 1, expires: 4, observedAt: 0, position: new Vector3(0, 1800, -1000), velocity: new Vector3() };
  const second = { ready: 3, expires: 6, observedAt: 2, position: new Vector3(1000, 1800, 0), velocity: new Vector3() };
  pilot.receiveCall(2, first);
  pilot.guidance(self, null, 1.2);
  pilot.receiveCall(3, second);
  assert.equal(pilot.guidance(self, null, 2.8).heading, 0);
  assert.equal(pilot.guidance(self, null, 3).heading, Math.PI / 2);
  assert.equal(pilot.mode, 'support');

  const withdrawal = pilot.guidance({ ...self, canFight: false }, null, 3.2);
  assert.equal(withdrawal.heading, Math.PI);
  assert.equal(withdrawal.aim, undefined);
  assert.equal(pilot.mode, 'withdraw');
});

test('rounds and working aircraft are both required to keep fighting', () => {
  const target = { alive: true, damage: 0.79, dogfightCannon: { rounds: 1 } };
  assert.equal(canFightDogfight(target), true);
  assert.equal(canFightDogfight({ ...target, damage: 0.8 }), false);
  assert.equal(canFightDogfight({ ...target, alive: false }), false);
  assert.equal(canFightDogfight({ ...target, dogfightCannon: { rounds: 0 } }), false);
});

test('gun sight tracking exposes pipper gap and stabilizes before burst authority', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const enemy = makePlane(2, 'hostile', -400);
  for (let tick = 0; tick <= 7; tick++) pilot.observe(self, [self, enemy], tick * 0.2, tick);
  const sight = {
    key: 2, inRange: true, rangeM: 400, point: new Vector3(0, 1800, -400),
    missM: 9, rightM: 9, upM: 0, boresightErrorRad: 0,
  };
  const guided = pilot.guidance(self, null, 1.6, sight);
  assert.equal(pilot.mode, 'gun-track');
  assert.ok(guided.aim);
  assert.ok(Array.isArray([guided.heading, guided.altitude, guided.speed]));
  assert.equal(pilot.trigger(self, [self, enemy], new Vector3(0, 0, -400), 1.6, sight), false);
  assert.equal(pilot.fireDecision, 'off-pipper');
  const aligned = { ...sight, missM: 2, rightM: 2 };
  assert.equal(pilot.trigger(self, [self, enemy], new Vector3(0, 0, -400), 2.4, aligned), true);
  assert.ok(['burst-started', 'burst-continuing'].includes(pilot.fireDecision));
});

test('a visible assignment persists until its cooldown makes another contact preferable', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const first = makePlane(2, 'hostile', -350);
  const second = makePlane(3, 'hostile', -500);
  const observe = tick => pilot.observe(self, [self, first, second], tick * 0.2, tick);
  for (let tick = 0; tick <= 7; tick++) observe(tick);
  const initial = pilot.contact.key;
  const alternate = initial === first.key ? second : first;
  alternate.position.z += 150;
  for (let tick = 8; tick <= 12; tick++) {
    observe(tick);
    assert.equal(pilot.contact.key, initial);
  }
  pilot.unproductiveUntil.set(initial, 10);
  observe(13);
  assert.equal(pilot.contact.key, alternate.key);
  assert.equal(pilot.targetSwitchReason, 'unproductive');
});

test('interceptors switch to confirmed pending strikes and respect contact cooldowns', () => {
  const interceptor = makePilot();
  interceptor.intercept = true;
  const patrol = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const escort = makePlane(2, 'hostile', -300);
  const bomber = { ...makePlane(3, 'hostile', -6000), strikePending: true };
  const observe = tick => {
    for (const pilot of [interceptor, patrol]) pilot.observe(self, [self, escort, bomber], tick * 0.2, tick);
  };
  for (let tick = 0; tick <= 7; tick++) observe(tick);
  assert.equal(interceptor.contact.key, escort.key);
  assert.equal(interceptor.tracks.has(bomber.key), false);

  bomber.position.z = -900;
  observe(8);
  assert.equal(interceptor.contact.key, escort.key);
  for (let tick = 9; tick <= 15; tick++) observe(tick);
  assert.equal(interceptor.contact.key, bomber.key);
  assert.equal(patrol.contact.key, escort.key);

  interceptor.unproductiveUntil.set(bomber.key, 4);
  observe(16);
  assert.equal(interceptor.contact.key, escort.key);
  bomber.strikePending = false;
  observe(20);
  assert.equal(interceptor.contact.key, escort.key);
});

test('burst feedback credits the original contact even after switching targets', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const aim = new Vector3(0, 0, -400);
  pilot.fresh = true;
  for (const time of [1, 2, 3]) {
    pilot.contact = { key: 2 };
    assert.equal(pilot.trigger(self, [self], aim, time), true);
    pilot.burst.rounds = 1;
    pilot.burst.hits = time === 3 ? 1 : 0;
    pilot.contact = { key: 3 };
    pilot.resolveBursts(time + 0.3, []);
    assert.ok(pilot.burst);
    pilot.resolveBursts(time + 0.96, []);
    assert.equal(pilot.burst, null);
    if (time === 2) assert.ok(pilot.unproductiveUntil.has(2));
  }
  assert.equal(pilot.missStreaks.get(2), 0);
  assert.equal(pilot.unproductiveUntil.has(2), false);
  assert.equal(pilot.missStreaks.has(3), false);
});

test('overlapping bursts wait for the original rounds and score in firing order', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const aim = new Vector3(0, 0, -400);
  pilot.fresh = true;
  pilot.contact = { key: 2 };
  pilot.missStreaks.set(2, 1);
  assert.equal(pilot.trigger(self, [self], aim, 1), true);
  const first = pilot.burst;
  first.rounds = 1;

  assert.equal(pilot.trigger(self, [self], aim, 2), true);
  const second = pilot.burst;
  second.rounds = 1;
  pilot.resolveBursts(3, [{ burst: first }]);
  assert.deepEqual(pilot.pendingBursts, [first, second]);
  assert.equal(pilot.missStreaks.get(2), 1);

  first.hits = 1;
  pilot.resolveBursts(3.2, []);
  assert.equal(pilot.pendingBursts.length, 0);
  assert.equal(pilot.missStreaks.get(2), 1);
  assert.equal(pilot.unproductiveUntil.has(2), false);
});

test('Hellcat interceptors start leveling before crossing a pending strike', () => {
  const pilot = makePilot();
  pilot.intercept = true;
  pilot.fresh = true;
  const self = makePlane(1, 'friendly', 0);
  self.velocity.y = 40;
  pilot.contact = {
    key: 2, position: new Vector3(0, 1850, -1700), velocity: new Vector3(0, -5, 70),
    range: 1700, seen: 1, strikePending: true,
  };

  assert.equal(pilot.guidance(self, null, 1).altitude, 1640);
  pilot.contact.strikePending = false;
  assert.ok(pilot.guidance(self, null, 1).altitude > self.position.y);
});

test('Zeros and Hellcats lead oncoming climbs and turns before switching to gun alignment', () => {
  const zero = {
    aircraftId: 'a6m2-zero',
    stallSpeedKnots: 78,
    reactionSec: { nominal: 0.4, startleMaximum: 1 },
    perception: { opticalRangeM: 5500, opticalBearingErrorDeg: 2, contactTtlSec: 1.4 },
    control: { bankLimitDeg: 65, loadLimitG: 6.5, pitchRateLimitDegS: 19, smoothSeconds: 0.18, vibrationRms: 0.035 },
    guidance: { pursuitSpeedOffsetMps: -8, searchSpeedOffsetMps: -8, cruiseStallFactor: 1.65, closingStallFactor: 1.65 },
  };
  for (const fighter of [zero, profile]) {
    const pilot = new SquadronDogfightPilot(fighter, 0, 37, 0, 1800, 100, new Vector3());
    pilot.intercept = fighter === profile;
    pilot.escort = fighter === zero;
    const self = makePlane(1, 'friendly', 0);
    const target = makePlane(2, 'hostile', -4200);
    target.position.y = 1550;
    target.velocity.set(25, 27, 90);
    pilot.fresh = true;
    pilot.contact = { ...target, range: 4200, seen: 1, strikePending: true };

    target.position.set(0, 1350, -5000);
    target.velocity.y = 0;
    assert.equal(pilot.guidance(self, null, 0.8).altitude, self.position.y,
      'holds altitude while a distant low contact builds an observable climb');
    target.velocity.y = 22;
    assert.ok(pilot.guidance(self, null, 0.9).altitude > self.position.y,
      'a long crossing prediction starts climbing even while the contact is still below');

    target.position.set(0, 1550, -4200);
    target.velocity.y = 27;
    const inbound = pilot.guidance(self, null, 1);
    assert.ok(inbound.heading > 0.1, 'the heading leads the crossing target');
    assert.ok(inbound.altitude > self.position.y, 'the target is expected to cross above the fighter');

    target.position.z = -500;
    pilot.contact.range = 500;
    pilot.contact.strikePending = false;
    const close = pilot.guidance(self, null, 1.2);
    assert.ok(close.heading < 0.06, 'nearby guidance uses short gun lead');
    assert.ok(close.altitude < self.position.y);
  }
});

test('opt-in first-pass alignment waits for the pipper, then expires after the first burst', () => {
  const pilot = new SquadronDogfightPilot({
    ...profile, gunnery: { firstPassRangeM: 550 },
  }, 1, 37, 0, 1800, 100, new Vector3());
  const self = makePlane(1, 'friendly', 0);
  const enemy = makePlane(2, 'hostile', -400);
  for (let tick = 0; tick <= 7; tick++) pilot.observe(self, [self, enemy], tick * 0.2, tick);
  pilot.contact.velocity.copy(enemy.velocity);
  const aim = enemy.position.clone().sub(self.position);
  const sight = { key: 2, inRange: true, rangeM: 400, point: enemy.position.clone().add(new Vector3(0, -15, 0)),
    missM: 1, rightM: 0, upM: 1 };
  pilot.guidance(self, null, 1.6, sight);
  assert.equal(pilot.trigger(self, [self, enemy], aim, 2.5, sight), false);
  sight.point.copy(enemy.position);
  assert.equal(pilot.trigger(self, [self, enemy], aim, 2.6, sight), true);
  assert.ok(pilot.firstPassSight(self, sight, 4));
  assert.equal(pilot.firstPassSight(self, sight, 5.5), null);
  pilot.fresh = false;
  assert.equal(pilot.firstPassSight(self, sight, 4), null);
});

test('a ballistic fire gate requires an in-range sight and measures alignment instead of lead', () => {
  const pilot = new SquadronDogfightPilot({
    ...profile, gunnery: { ballisticFireGate: true },
  }, 1, 37, 0, 1800, 100, new Vector3());
  const self = makePlane(1, 'friendly', 0);
  const enemy = makePlane(2, 'hostile', -400);
  for (let tick = 0; tick <= 7; tick++) pilot.observe(self, [self, enemy], tick * 0.2, tick);
  const aim = enemy.position.clone().sub(self.position);
  const sight = {
    key: 2, inRange: true, rangeM: 400, missM: 50, rightM: 50, upM: 0,
    point: enemy.position.clone().add(new Vector3(8, 0, 0)),
  };
  pilot.solutionSince = 1.4;
  assert.equal(pilot.trigger(self, [self, enemy], aim, 2), false);
  assert.equal(pilot.fireDecision, 'no-ballistic-sight');
  assert.equal(pilot.trigger(self, [self, enemy], aim, 2, { ...sight, rangeM: 901 }), false);
  assert.equal(pilot.fireDecision, 'out-of-range');
  assert.equal(pilot.trigger(self, [self, enemy], aim, 2, sight), false);
  assert.equal(pilot.fireDecision, 'off-pipper');
  sight.point.copy(enemy.position);
  const wingman = makePlane(3, 'friendly', -200);
  assert.equal(pilot.trigger(self, [self, enemy, wingman], aim, 2, sight), false);
  assert.equal(pilot.fireDecision, 'friendly-in-line');
  assert.equal(pilot.trigger(self, [self, enemy], aim, 2, sight), true);
  assert.equal(pilot.sightMissM, 0);
});

test('ballistic sight following steers toward a pipper above and to the right', () => {
  const self = makePlane(1, 'friendly', 0);
  const enemy = makePlane(2, 'hostile', -400);
  const sight = { key: 2, inRange: true, rangeM: 400, point: enemy.position.clone().add(new Vector3(4, 4, 0)) };
  const guidance = gain => {
    const pilot = new SquadronDogfightPilot({
      ...profile, gunnery: { ballisticFireGate: true, sightHeadingGain: gain, sightAltitudeGain: gain },
    }, 1, 37, 0, 1800, 100, new Vector3());
    for (let tick = 0; tick <= 7; tick++) pilot.observe(self, [self, enemy], tick * 0.2, tick);
    return pilot.guidance(self, null, 1.6, sight);
  };
  const baseline = guidance(0);
  const corrected = guidance(1);
  assert.ok(corrected.heading > baseline.heading);
  assert.ok(corrected.altitude > baseline.altitude);
});

test('predictive bursts supplement alignment only while the sight is closing', () => {
  for (const distance of [150, 275, 650]) {
    const self = makePlane(1, 'friendly', 0);
    const enemy = makePlane(2, 'hostile', -distance);
    const createPilot = () => {
      const pilot = new SquadronDogfightPilot({
        ...profile, gunnery: { ballisticFireGate: true, predictiveBurst: true },
      }, 1, 37, 0, 1800, 100, new Vector3());
      pilot.contact = { key: 2, first: 0 };
      pilot.fresh = true;
      return pilot;
    };
    const aim = enemy.position.clone().sub(self.position);
    const sight = rightM => ({
      key: 2, inRange: true, rangeM: distance,
      point: enemy.position.clone().add(new Vector3(rightM, 0, 0)),
    });
    const closing = createPilot();
    assert.equal(closing.trigger(self, [self, enemy], aim, 1, sight(8)), false);
    const wingman = makePlane(3, 'friendly', -100);
    assert.equal(closing.trigger(self, [self, enemy, wingman], aim, 1.2, sight(6)), false);
    assert.equal(closing.fireDecision, 'friendly-in-line');
    assert.equal(closing.trigger(self, [self, enemy], aim, 1.4, sight(5.3)), true);
    assert.equal(closing.fireDecision, 'predictive-burst-started');
    assert.ok(Math.abs(closing.shotUntil - 1.54) < 1e-9);

    const tooLate = createPilot();
    tooLate.trigger(self, [self, enemy], aim, 1, sight(7));
    assert.equal(tooLate.trigger(self, [self, enemy], aim, 1.2, sight(6)), false);

    const diverging = createPilot();
    diverging.trigger(self, [self, enemy], aim, 1, sight(6));
    assert.equal(diverging.trigger(self, [self, enemy], aim, 1.2, sight(7)), false);
    diverging.solutionSince = 0;
    assert.equal(diverging.trigger(self, [self, enemy], aim, 1.4, sight(0)), true);
    assert.equal(diverging.fireDecision, 'burst-started');
    assert.ok(Math.abs(diverging.shotUntil - 1.64) < 1e-9);
  }
});

test('search clears dead or expired lastContact instead of circling forever', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const enemy = makePlane(2, 'hostile', -400);
  for (let tick = 0; tick <= 7; tick++) pilot.observe(self, [self, enemy], tick * 0.2, tick);
  assert.ok(pilot.lastContact);

  // Dead target clears lastContact immediately and returns to formation.
  enemy.alive = false;
  pilot.observe(self, [self, enemy], 2.8, 14);
  assert.equal(pilot.lastContact, null);
  pilot.guidance(self, null, 2.8);
  assert.equal(pilot.mode, 'formation');

  // An unseen live target expires after 20s so the fighter stops orbiting stale coordinates.
  enemy.alive = true;
  for (let tick = 20; tick <= 27; tick++) pilot.observe(self, [self, enemy], tick * 0.2, tick);
  assert.ok(pilot.lastContact);
  enemy.position.z = -9000;
  pilot.observe(self, [self, enemy], 30, 150);
  assert.equal(pilot.lastContact, null);
  pilot.guidance(self, null, 30);
  assert.equal(pilot.mode, 'formation');
});

test('sightFollowSecure engages from sightSince even before pipper enters acceptanceM', () => {
  const pilot = new SquadronDogfightPilot({
    ...profile,
    gunnery: {
      ballisticFireGate: true,
      acceptanceM: 5,
      sightHeadingGain: 0.65,
      sightAltitudeGain: 0,
      sightFollowSecureSec: 0.2,
    },
  }, 1, 37, 0, 1800, 100, new Vector3());
  const self = makePlane(1, 'friendly', 0);
  const enemy = makePlane(2, 'hostile', -400);
  for (let tick = 0; tick <= 7; tick++) pilot.observe(self, [self, enemy], tick * 0.2, tick);
  const offSight = {
    key: 2, inRange: true, rangeM: 400,
    point: enemy.position.clone().add(new Vector3(20, 0, 0)),
  };
  const first = pilot.guidance(self, null, 1.4, offSight);
  const secured = pilot.guidance(self, null, 1.8, offSight);
  assert.ok(secured.heading > first.heading, 'sight following steers toward right pipper offset after sightFollowSecureSec');
});

test('launch recovery clears the entry speed before returning to pursuit', () => {
  const pilot = makePilot();
  pilot.speed = 85 * 0.514444;
  pilot.intercept = true;
  const self = makePlane(1, 'friendly', 0);
  for (const iasKnots of [85, 125, 135, 149]) {
    const command = pilot.guidance({ ...self, iasKnots }, null, iasKnots);
    assert.equal(pilot.mode, 'extend');
    assert.ok(command.speed > 151.2 * 0.514444);
  }
  pilot.guidance(self, null, 152);
  assert.equal(pilot.mode, 'formation');
});

test('only stagnant passes break after fifteen seconds and then resume', () => {
  for (const closing of [true, false]) {
    const pilot = makePilot();
    pilot.escort = true;
    const self = makePlane(1, 'friendly', 0);
    pilot.fresh = true;
    for (let tick = 0; tick <= 75; tick++) {
      const range = 3000 - (closing ? 10 * tick : 0);
      pilot.contact = { ...makePlane(2, 'hostile', -range), range, bearing: 0 };
      pilot.guidance(self, null, tick / 5);
    }
    assert.equal(pilot.mode, closing ? 'engage' : 'reposition');
    pilot.guidance(self, null, 19.2);
    assert.equal(pilot.mode, 'engage');
  }
});

test('an approaching off-axis close pass breaks early', () => {
  const pilot = makePilot();
  pilot.intercept = pilot.fresh = true;
  const self = makePlane(1, 'friendly', 0);
  pilot.contact = { ...makePlane(2, 'hostile', -100), range: 141, bearing: Math.PI / 4 };
  pilot.contact.position.x = 100;
  pilot.contact.velocity.z = 100;
  pilot.guidance(self, null, 1);
  pilot.guidance(self, null, 1.2);
  assert.equal(pilot.mode, 'engage', 'head-on merge is not an overtake');
  pilot.contact.velocity.z = -30;
  pilot.guidance(self, null, 1.4);
  assert.equal(pilot.mode, 'reposition');
});

test('a crossing ally outside the current cone blocks only a future intersection', () => {
  const pilot = makePilot();
  const self = makePlane(1, 'friendly', 0);
  const other = makePlane(2, 'friendly', -200);
  other.position.x = 40;
  other.velocity.x = -140;
  pilot.fresh = true;
  const aim = new Vector3(0, 0, -400);
  assert.equal(pilot.trigger(self, [self, other], aim, 1), false);
  assert.equal(pilot.fireDecision, 'friendly-in-line');
  other.velocity.x = 140;
  assert.equal(pilot.trigger(self, [self, other], aim, 1.2), true);
});

test('delayed pair claims release a target when one claimant is lost', () => {
  const pilot = makePilot();
  pilot.escort = true;
  const allies = [1, 2, 3].map(key => ({ ...makePlane(key, 'friendly', 0), groupId: 'a' }));
  const self = allies[2];
  const enemies = [4, 5].map(key => makePlane(key, 'hostile', -400 * key));
  const sample = tick => pilot.observe(self, [...allies, ...enemies], tick / 5, tick);
  for (let tick = 0; tick <= 8; tick++) sample(tick);
  const key = pilot.contact.key;
  for (const sender of [1, 2]) pilot.receiveCall(sender, { key, ready: 2, expires: 5, observedAt: 1 });
  sample(9);
  assert.equal(pilot.contact.key, key);
  sample(10);
  assert.equal(pilot.contact.key, key, 'keep an active pass');
  pilot.lastContact = null;
  sample(11);
  assert.notEqual(pilot.contact.key, key);
  allies[0].alive = false;
  enemies.find(t => t.key !== key).alive = false;
  sample(12);
  assert.equal(pilot.contact.key, key);
});
