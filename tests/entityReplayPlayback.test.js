import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, Mesh, BufferGeometry, MeshBasicMaterial } from 'three';
import { AddonVesselLayer } from '../src/environment/AddonVessels.js';
import { ReplayRecorder } from '../src/core/ReplayRecorder.js';
import { encodeTrack, decodeTrack } from '../src/replay/ReplayCodec.js';
import { createEntityReplayPlayback, normalizeReplayEntities, sampleEntityPose } from '../src/replay/EntityReplayPlayback.js';

const baseTelemetry = {
  x: 0, z: 0, altitudeFt: 1000, iasKnots: 150, tasKnots: 155, groundSpeedKnots: 150,
  vsiFpm: 0, radioAltFt: 1000, mach: 0.25, gForce: 1, pitchDeg: 0, rollDeg: 0, headingDeg: 90,
};
const quat = { x: 0, y: 0, z: 0, w: 1 };

function recordSeconds(recorder, seconds) {
  const steps = Math.round(seconds / 0.1);
  for (let i = 0; i < steps; i++) recorder.update(0.1, { ...baseTelemetry, x: i }, quat);
}

test('live vessels spawned before ReplayRecorder.start() are snapshotted without leaking empty starts', () => {
  const layer = new AddonVesselLayer();
  const recorder = new ReplayRecorder();
  layer.replayRecorder = recorder;
  recorder.attachVesselLayer(layer);
  const descriptor = { id: 'cv6', model: { url: 'https://example.test/cv6.glb', sha256: 'a'.repeat(64) } };
  layer.spawnVessel({ id: 'enterprise', faction: 'friendly', start: { x: 10, z: 20, headingDeg: 270, speedKnots: 20 } }, descriptor);

  // Start recording AFTER the carrier spawned (spectator takeover / debrief continue).
  recorder.start({ airport: 'incheon', aircraft: 'f6f-hellcat', scenario: 'cruise' });
  recordSeconds(recorder, 6);
  const track = decodeTrack(encodeTrack(recorder.finish()));
  assert.equal(track.metadata.entities.length, 1);
  assert.equal(track.metadata.entities[0].id, 'enterprise');
  assert.equal(track.metadata.entities[0].kind, 'vessel');
  assert.equal(track.metadata.entities[0].asset.url, descriptor.model.url);
  assert.equal(track.metadata.entities[0].asset.sha256, descriptor.model.sha256);
  assert.equal(track.metadata.entities[0].startSec, 0);

  // Once live vessels are cleared, the next sortie must not inherit the old carrier.
  layer.clear();
  recorder.start(track.metadata);
  recordSeconds(recorder, 6);
  assert.equal(recorder.finish().metadata.entities, undefined);
});

test('EntityReplayPlayback registers vessel SHA-256 pins before calling loader.load', () => {
  let seenPin = null;
  const loader = {
    assetForUrl: null,
    load(url, onLoad) {
      seenPin = this.assetForUrl?.(url) ?? null;
      onLoad({ scene: new Group() });
    },
  };
  const layer = new AddonVesselLayer();
  layer._loader = loader;
  const pin = { url: 'https://example.test/akagi.glb', sha256: 'b'.repeat(64) };
  const playback = createEntityReplayPlayback({
    vesselLayer: layer,
    metadata: {
      entities: [{
        id: 'akagi',
        kind: 'vessel',
        faction: 'hostile',
        asset: pin,
        startSec: 0,
        velocity: { x: 0, z: 0 },
        samples: [[0, 50, 0, -100, 90, 0, 0]],
      }],
    },
  });
  assert.equal(playback.count, 1);
  assert.deepEqual(seenPin, pin);
  playback.dispose();
  assert.equal(layer.vessels.length, 0);
});

test('script-spawned object entities record spawn/setPose/despawn and replay with interpolation', async () => {
  const recorder = new ReplayRecorder();
  recorder.start({ airport: 'incheon', aircraft: 'f6f-hellcat', scenario: 'cruise' });
  recordSeconds(recorder, 1);
  recorder.recordEntityEvent({
    op: 'spawn',
    id: 'addon-script:aa:mount-1',
    asset: { url: 'https://example.test/aa.glb', sha256: 'c'.repeat(64), transform: { scale: 2 } },
    pose: { x: 0, y: 12, z: 0, headingDeg: 350, pitchDeg: 0, rollDeg: 0 },
  });
  recordSeconds(recorder, 2);
  recorder.recordEntityEvent({
    op: 'setPose',
    id: 'addon-script:aa:mount-1',
    pose: { x: 20, y: 12, z: -10, headingDeg: 10, pitchDeg: 5, rollDeg: 0 },
  });
  recordSeconds(recorder, 2);
  recorder.recordEntityEvent({ op: 'despawn', id: 'addon-script:aa:mount-1' });
  recordSeconds(recorder, 1);

  const track = decodeTrack(encodeTrack(recorder.finish()));
  const scene = new Group();
  const mesh = new Mesh(new BufferGeometry(), new MeshBasicMaterial());
  let disposed = 0;
  mesh.geometry.dispose = () => { disposed++; };
  mesh.material.dispose = () => { disposed++; };

  const playback = createEntityReplayPlayback({
    scene,
    metadata: track.metadata,
    loadModel: async () => mesh,
  });
  await new Promise(resolve => setTimeout(resolve, 0));

  playback.seek(0.5);
  assert.equal(playback.items[0].root.visible, false);
  playback.seek(2.0);
  assert.equal(playback.items[0].root.visible, true);
  assert.equal(Math.round(playback.items[0].root.position.x), 10);
  assert.equal(mesh.scale.x, 2);
  playback.seek(5.5);
  assert.equal(playback.items[0].root.visible, false);

  playback.dispose();
  assert.equal(disposed, 2);
  assert.equal(scene.children.length, 0);
});

test('heading interpolation wraps across 0/360 and legacy metadata.vessels normalize cleanly', () => {
  const pose = sampleEntityPose({
    startSec: 0,
    samples: [[0, 0, 0, 0, 350, 0, 0], [10, 100, 0, 0, 10, 0, 0]],
  }, 5);
  assert.equal(Math.round(pose.headingDeg % 360), 0);

  const normalized = normalizeReplayEntities({
    vessels: [{
      id: 'legacy-cv',
      faction: 'friendly',
      x: 1, y: 0, z: 2,
      velocity: { x: 3, z: 4 },
      headingDeg: 180,
      startSec: 1,
      descriptor: { id: 'legacy-cv', model: { url: 'https://example.test/cv.glb', sha256: 'd'.repeat(64) } },
    }],
  });
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].kind, 'vessel');
  assert.equal(normalized[0].asset.url, 'https://example.test/cv.glb');
});
