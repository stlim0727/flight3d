import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera, Scene, Vector3 } from 'three';
import { createAddonScenarioDriver } from '../src/addons/addonScenarioDriver.js';
import { createScenarioAudio } from '../src/addons/scenarioAudio.js';
import { createScenarioEffects } from '../src/addons/scenarioEffects.js';
import { validateScriptCommand } from '../src/addons/scenarioScripts.js';
import { FLOW } from '../src/ui/GameFlowController.js';

const at = { x: 20, y: 0, z: 0 };
const puff = { kind: 'puff', position: at, sizeM: 2, color: '#ff8000', lifetimeSec: 1 };
const beam = { ...puff, kind: 'beam', end: { x: 20, y: 0, z: -10 } };
const sound = { preset: 'chime', position: at, volume: 0.8, pitch: 1.25 };
const capabilities = ['fx.emit', 'audio.playSound'];

function fakeAudio() {
  const sources = [];
  const gains = [];
  const pans = [];
  const param = () => ({ setTargetAtTime(value) { this.value = value; } });
  const node = () => ({
    connect(next) { this.next = next; },
    disconnect() { this.disconnected = true; },
  });
  const ctx = {
    state: 'running', currentTime: 0,
    createBuffer(_channels, length) {
      const samples = new Float32Array(length);
      return { getChannelData: () => samples };
    },
    createBufferSource() {
      const source = {
        ...node(), playbackRate: param(),
        start() { this.started = true; },
        stop() { this.stopped = true; },
      };
      sources.push(source);
      return source;
    },
    createGain() {
      const gain = { ...node(), gain: param() };
      gains.push(gain);
      return gain;
    },
    createStereoPanner() {
      const pan = { ...node(), pan: param() };
      pans.push(pan);
      return pan;
    },
    createBiquadFilter: () => ({ ...node(), frequency: param() }),
  };
  return { audio: { ctx, masterGain: node(), effectiveVolume: 1 }, sources, gains, pans };
}

test('scenario cue validation requires capabilities and bounds command payloads', () => {
  const result = validateScriptCommand({ fx: [beam], sounds: [sound] }, capabilities);
  assert.deepEqual(result, { ok: true, command: { fx: [beam], sounds: [sound] } });
  for (const command of [
    { fx: [{ ...beam, end: { ...at, z: 1001 } }] },
    { fx: [{ ...beam, trailM: 101 }] },
    { fx: [{ ...puff, lifetimeSec: 30 }] },
    { fx: Array(65).fill(puff) },
    { sounds: [{ ...sound, preset: 'https://example.test/sample.ogg' }] },
    { sounds: [{ ...sound, pitch: 12 }] },
  ]) assert.equal(validateScriptCommand(command, capabilities).ok, false);
  assert.equal(validateScriptCommand({ fx: [puff], sounds: [sound] }, ['fx.emit']).ok, false);
  assert.equal(validateScriptCommand({ fx: Array(64).fill(puff) }, capabilities).ok, true);
});

test('effects pool bounds allocation, orients beams, and reuses expired visuals', () => {
  const scene = new Scene();
  const effects = createScenarioEffects(scene);
  for (let index = 0; index < 70; index++) effects.emit('one', puff);
  assert.equal(scene.children.length, 64);
  effects.emit('two', beam);
  effects.emit('two', { ...puff, kind: 'decal' });
  const [, beamMesh, decalMesh] = scene.children.slice(-3);
  assert.deepEqual(beamMesh.position.toArray(), [20, 0, -5]);
  assert.ok(new Vector3(0, 1, 0).applyQuaternion(beamMesh.quaternion).distanceTo(new Vector3(0, 0, -1)) < 1e-8);
  assert.equal(decalMesh.position.y, 0.03);
  effects.update(0.5);
  assert.equal(scene.children[0].scale.x, 3);
  assert.equal(scene.children[0].material.opacity, 0.325);
  effects.removeOwner('one');
  assert.equal(scene.children.filter(mesh => mesh.visible).length, 2);
  effects.update(0.5);
  effects.emit('three', puff);
  assert.equal(scene.children.length, 66);
  assert.equal(scene.children.filter(mesh => mesh.visible).length, 1);
  effects.dispose();
  assert.equal(scene.children.length, 0);
});

test('traveling beams grow from the origin, move along the path, and release their slot', () => {
  const scene = new Scene();
  const effects = createScenarioEffects(scene);
  const tracer = { ...beam, trailM: 2 };
  assert.deepEqual(validateScriptCommand({ fx: [tracer] }, capabilities).command.fx, [tracer]);
  effects.emit('aa', tracer);
  const [mesh] = scene.children;
  assert.equal(mesh.scale.y, 0);
  assert.equal(mesh.scale.x, tracer.sizeM / 3);
  assert.ok(mesh.geometry.parameters.radiusBottom < mesh.geometry.parameters.radiusTop);
  effects.update(0.1);
  assert.equal(mesh.position.z, -0.5);
  assert.equal(mesh.scale.y, 1);
  const initialOpacity = mesh.material.opacity;
  effects.update(0.4);
  assert.equal(mesh.position.z, -4);
  assert.equal(mesh.scale.y, 2);
  assert.ok(mesh.material.opacity < initialOpacity);
  effects.update(0.5);
  assert.equal(mesh.visible, false);
  effects.emit('aa', beam);
  effects.update(0.1);
  assert.equal(mesh.position.z, -5);
  assert.equal(mesh.scale.y, 10);
  assert.equal(mesh.scale.x, beam.sizeM);
  assert.equal(mesh.geometry.parameters.radiusBottom, mesh.geometry.parameters.radiusTop);
  effects.dispose();
});

test('spatial audio uses the master mixer, limits voices, and follows the camera', () => {
  const { audio, sources, gains, pans } = fakeAudio();
  const camera = new PerspectiveCamera();
  const player = createScenarioAudio(audio, () => camera);
  player.play('ignored', { ...sound, position: { ...at, x: 3000 } });
  for (let index = 0; index < 10; index++) player.play('one', sound);
  assert.equal(sources.length, 8);
  assert.ok(sources[0].started);
  assert.equal(sources[0].playbackRate.value, sound.pitch);
  assert.equal(pans[0].next, audio.masterGain);
  assert.ok(pans[0].pan.value > 0);
  const nearGain = gains[0].gain.value;
  camera.position.x = 220;
  player.update(0.1);
  assert.ok(pans[0].pan.value < 0);
  assert.ok(gains[0].gain.value < nearGain);
  sources[0].onended();
  assert.ok(sources[0].disconnected);
  player.play('two', sound);
  player.play('two', sound);
  assert.equal(sources.length, 9);
  player.removeOwner('one');
  assert.ok(sources.slice(1, 8).every(source => source.stopped));
  assert.equal(sources[8].stopped, undefined);
  player.update(0);
  assert.ok(sources[8].stopped);
  audio.effectiveVolume = 0;
  player.update(1);
  player.play('ignored', sound);
  assert.equal(sources.length, 9);
  player.dispose();
});

test('audio contexts without stereo panning still route cues through the master mixer', () => {
  const { audio, gains } = fakeAudio();
  delete audio.ctx.createStereoPanner;
  const camera = new PerspectiveCamera();
  const player = createScenarioAudio(audio, () => camera);
  player.play('one', sound);
  assert.equal(gains[0].next, audio.masterGain);
  player.dispose();
});

test('scenario driver presents cues and cleans them up when the script is disabled', async () => {
  const { audio, sources } = fakeAudio();
  const scene = new Scene();
  const sim = { scene, audio, camera: new PerspectiveCamera(), gameFlow: { state: FLOW.FLIGHT }, demoDirector: {} };
  const commands = [{ fx: [puff], sounds: [sound] }, { invalid: true }];
  const driver = createAddonScenarioDriver(sim, {
    loadScript: async () => ({
      create: () => ({}),
      step: async () => commands.shift(),
      dispose() {},
    }),
  });
  driver.start(null, {
    id: 'cue-demo', scripts: [{ id: 'cues', capabilities }],
    objectives: [{ id: 'survive', type: 'survive', durationSec: 10 }],
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  driver.update(0.1);
  await flush();
  assert.equal(scene.children[0].visible, true);
  assert.equal(sources[0].started, true);
  driver.update(0.1);
  await flush();
  assert.equal(scene.children[0].visible, false);
  assert.equal(sources[0].stopped, true);
  driver.stop();
  assert.equal(scene.children.length, 0);
});
