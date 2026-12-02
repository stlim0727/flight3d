import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { resolvePersonaProfile } from '../src/persona/pacificPilotPersonas.js';
import { SquadronDogfightPilot } from '../src/persona/SquadronDogfight.js';

const profile = resolvePersonaProfile('f6f-dogfight');
const makePilot = () => new SquadronDogfightPilot(profile, 1, 37, 0, 1800, 100, new Vector3(45, 0, 35));
const makePlane = (key, faction, z) => ({
  key, faction, alive: true, position: new Vector3(0, 1800, z),
  velocity: new Vector3(0, 0, -100), quaternion: new Quaternion(), heading: 0, iasKnots: 190,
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
  pilot.call = { ready: 1.3, expires: 4.3, bearing: Math.PI / 4 };
  assert.equal(pilot.guidance(self, null, 1.2).heading, 0);
  assert.equal(pilot.guidance(self, null, 1.4).heading, Math.PI / 4);
  assert.equal(pilot.mode, 'support');
  assert.equal(pilot.trigger(self, [self], new Vector3(0, 0, -400), 1.4), false);
  pilot.guidance(self, null, 4.4);
  assert.equal(pilot.mode, 'formation');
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
