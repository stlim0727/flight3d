import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AIRCRAFT_PERFORMANCE,
  PERSONA_PROFILES,
  PILOT_PERSONAS,
  resolvePersonaIds,
  resolvePersonaProfile,
} from '../src/persona/pacificPilotPersonas.js';

test('aircraft performance is real-model reference data and never contains pilot limits', () => {
  assert.equal(AIRCRAFT_PERFORMANCE['f6f-hellcat'].massKg.loaded, 5528);
  assert.equal(AIRCRAFT_PERFORMANCE['f6f-hellcat'].performance.maxSpeedKts.criticalAltitude, 330);
  assert.equal(AIRCRAFT_PERFORMANCE['a6m2-zero'].massKg.loaded, 2410);
  assert.equal(AIRCRAFT_PERFORMANCE['a6m2-zero'].performance.maxSpeedKts.criticalAltitude, 288);
  for (const aircraft of Object.values(AIRCRAFT_PERFORMANCE)) {
    assert.ok(!('reactionSec' in aircraft));
    assert.ok(!('bankLimitDeg' in aircraft));
    assert.ok(!Object.keys(aircraft).some(key => key.toLowerCase().includes('skill')));
  }
});

test('each aircraft has carrier, squadron, and dogfight personas with bounded human ability', () => {
  assert.deepEqual(resolvePersonaIds({ aircraftId: 'f6f-hellcat' }).sort(), [
    'f6f-carrier', 'f6f-dogfight', 'f6f-squadron',
  ]);
  assert.deepEqual(resolvePersonaIds({ aircraftId: 'a6m2-zero' }).sort(), [
    'a6m2-carrier', 'a6m2-dogfight', 'a6m2-squadron',
  ]);
  for (const [id, pilot] of Object.entries(PILOT_PERSONAS)) {
    assert.ok(pilot.reactionSec.nominal >= 0.35, `${id} reaction time should remain human`);
    assert.ok(pilot.reactionSec.nominal <= 0.8, `${id} reaction time should not be superhumanly slow`);
    assert.ok(pilot.perception.contactTtlSec > 0 && pilot.perception.contactTtlSec <= 2);
    assert.ok(pilot.control.loadLimitG > 0 && pilot.control.loadLimitG <= 7.5);
    assert.ok(pilot.control.bankLimitDeg > 30 && pilot.control.bankLimitDeg <= 70);
    assert.ok(pilot.procedure.length >= 2);
  }
});

test('F6F and A6M2 dogfight personas differ in perception and tactics', () => {
  const f6f = resolvePersonaProfile('f6f-dogfight');
  const a6m2 = resolvePersonaProfile('a6m2-dogfight');
  assert.equal(f6f.aircraft.id, 'f6f-hellcat');
  assert.equal(a6m2.aircraft.id, 'a6m2-zero');
  assert.notEqual(f6f.pilot.label, a6m2.pilot.label);
  assert.notDeepEqual(f6f.pilot.procedure, a6m2.pilot.procedure);
  assert.ok(a6m2.pilot.perception.opticalBearingErrorDeg < f6f.pilot.perception.opticalBearingErrorDeg);
  assert.ok(a6m2.pilot.control.bankLimitDeg > f6f.pilot.control.bankLimitDeg);
});

test('a profile resolves aircraft and pilot together but cannot mutate either', () => {
  const profile = resolvePersonaProfile('f6f-carrier');
  assert.equal(profile.personaId, 'usn-carrier');
  assert.equal(profile.task, undefined);
  assert.equal(profile.aircraft.id, 'f6f-hellcat');
  assert.equal(profile.pilot.task, 'carrier-ops');
  assert.throws(() => { profile.aircraft.massKg = {}; }, TypeError);
  assert.throws(() => { profile.pilot.reactionSec = {}; }, TypeError);
  assert.throws(() => { profile.aircraft.massKg.loaded = 1; }, TypeError);
  assert.throws(() => { profile.pilot.control.loadLimitG = 99; }, TypeError);
  assert.throws(() => { profile.pilot.procedure.push('ignore limits'); }, TypeError);
  assert.equal(resolvePersonaProfile('f6f-dogfight').aircraft.massKg.loaded, 5528);
  assert.equal(resolvePersonaProfile('missing'), null);
  for (const id of Object.keys(PERSONA_PROFILES)) {
    assert.ok(resolvePersonaProfile(id));
  }
});
