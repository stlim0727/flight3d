import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateAddonManifest } from '../src/addons/addonContract.js';
import { scenarioPackFromProfile } from '../src/addons/scenarioPackBinding.js';
import { prepareFormationPilotPrograms } from '../src/addons/runtime/formationPilotProgram.js';
import { setBehaviorApprovalUrls } from '../src/addons/runtime/loadApprovedAddonBehavior.js';
import { AirToAirMissileSystem } from '../src/weapons/AirToAirMissileSystem.js';

const policyUrl = 'https://pack.example/behavior-approvals.json';
test.beforeEach(() => setBehaviorApprovalUrls([policyUrl]));
test.after(() => setBehaviorApprovalUrls([]));

const source = `
  export function create({ role, slot }) { return { role, slot, samples: 0 }; }
  export function step(state, tick, observation) {
    state.samples++;
    const bomber = state.role === 'bomber';
    if (bomber && !observation.reference) throw Error('missing reference');
    if (!observation.own.quaternion || !observation.nearestTraffic) throw Error('missing traffic or pose');
    return {
      elevator: 0.01, aileron: state.slot === 0 ? -0.1 : 0.1, rudder: 0, brakes: 0,
      throttle: state.samples / 10, phase: bomber ? 'dive' : 'engage',
      release: observation.payloadAvailable || !bomber,
    };
  }
  export function event() { return null; }
  export function snapshot(state) { return state; }
  export function restore(state, data) { Object.assign(state, data); }
  export function dispose() {}
`;

function fixture(guest = source) {
  const pilotProgram = {
    kind: 'formation-pilot', abiVersion: 1, url: 'https://pack.example/formation.js',
    sha256: createHash('sha256').update(guest).digest('hex'),
    capabilities: ['pilot.observation.read', 'pilot.controls.propose'],
  };
  const start = { frame: 'wgs84', latitude: 0, longitude: 0, headingDeg: 0, altitudeM: 1000 };
  const manifest = {
    schemaVersion: 1, id: 'test/scenario/formations', publisher: 'test', version: '1.0.0',
    addonApiRange: { min: '1.0.0', maxExclusive: '2.0.0' }, dependencies: [],
    license: 'CC0-1.0', attribution: 'Test',
    scenario: {
      id: 'formations', kind: 'challenge', start, events: [], requiredAddons: [],
      objectives: [{ id: 'survive', type: 'survive', durationSec: 60 }],
      formations: [
        { id: 'fighters', aircraftId: 'F16', pilotKind: 'dogfight', pilotProgram, count: 2,
          start, faction: 'friendly' },
        { id: 'bombers', aircraftId: 'F16', pilotKind: 'bomber', pilotProgram, count: 1,
          strikeTarget: { kind: 'world', x: 0, y: 0, z: -400 }, faction: 'hostile',
          start: { ...start, altitudeM: 1100 } },
      ],
    },
  };
  const approved = { schemaVersion: 1, approvals: [pilotProgram] };
  const fetchImpl = async url => url === pilotProgram.url ? new Response(guest) : Response.json(approved);
  return { manifest, pilotProgram, fetchImpl, approved };
}

function bind(manifest) {
  return scenarioPackFromProfile({ pins: [{ id: manifest.id, version: manifest.version, manifest }] }, manifest.id);
}

test('formation pilot descriptors are bounded and survive pinned scenario binding', async () => {
  const { manifest, pilotProgram, approved, fetchImpl } = fixture();
  const { formations } = bind(manifest);
  assert.deepEqual(formations[0].pilotProgram, pilotProgram);
  assert.ok(Object.isFrozen(formations[0].pilotProgram.capabilities));
  const broken = manifest.scenario.formations[0];
  broken.pilotProgram = { ...pilotProgram, capabilities: [...pilotProgram.capabilities, 'entities.spawn'] };
  assert.match(validateAddonManifest(manifest).errors.join(), /formations\[0\]\.pilotProgram/);
  await assert.rejects(prepareFormationPilotPrograms(formations, null, {
    fetchImpl: async url => url === pilotProgram.url ? new Response('altered') : Response.json(approved),
  }), /checksum|sha256/);
  approved.approvals = [];
  await assert.rejects(prepareFormationPilotPrograms(formations, null, { fetchImpl }), /unreviewed-module/);
});

test('injected fighters and bombers have independent state and host-owned release', async () => {
  const { manifest, fetchImpl } = fixture();
  const { formations } = bind(manifest);
  const combat = new AirToAirMissileSystem();
  assert.throws(() => combat.spawnFormation(formations[0]), /not-loaded/);
  combat.formationPilotPrograms = await prepareFormationPilotPrograms(formations, null, { fetchImpl, initDeadlineMs: 250 });
  const fighters = combat.spawnFormation(formations[0]);
  const [bomber] = combat.spawnFormation(formations[1]);
  try {
    const world = { active: false, spectator: true, terrainHeight: () => 0 };
    const dt = 1 / 120;
    const releases = [];
    for (let tick = 0; tick < 52; tick++) {
      releases.push(...combat.update(dt, world).filter(event => event.type === 'bombRelease'));
    }
    assert.deepEqual(fighters.map(fighter => fighter.addonPilot.mode), ['engage', 'engage']);
    assert.deepEqual(fighters.map(fighter => fighter.dogfightCommand.controls.aileron), [-0.1, 0.1]);
    assert.deepEqual(fighters.map(fighter => fighter.flight.command.throttle), [0.2, 0.2]);
    assert.equal(releases.length, 1);
    assert.equal(releases[0].source, bomber);
    assert.equal(bomber.addonPilot.mode, 'egress');
    assert.equal(bomber.dogfightCannon, undefined);
  } finally {
    combat.reset();
  }
  assert.equal(bomber.addonPilot.vm, null);
});

test('invalid guest controls cannot reach the aircraft or release payload', async () => {
  const { manifest, fetchImpl } = fixture(source.replace('elevator: 0.01', 'elevator: 2'));
  const { formations } = bind(manifest);
  const combat = new AirToAirMissileSystem();
  combat.formationPilotPrograms = await prepareFormationPilotPrograms(formations, null, { fetchImpl, initDeadlineMs: 250 });
  combat.spawnFormation(formations[0]);
  const [bomber] = combat.spawnFormation(formations[1]);
  try {
    const world = { active: false, spectator: true, terrainHeight: () => 0 };
    const events = combat.update(0.6, world);
    assert.equal(bomber.addonPilot.error, 'invalid-formation-pilot-command');
    assert.equal(bomber.addonPilot.vm, null);
    assert.ok(Math.abs(bomber.flight.command.elevator) <= 1);
    assert.ok(!events.some(event => event.type === 'bombRelease'));
  } finally {
    combat.reset();
  }
});
