import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeBridgeSpan,
  decodeGeographicBuildingTile,
  decodeGeographicOverviewTile,
  decodeGeographicRoadTile,
  decodeGeographicTile,
  decodeRoadWidth,
} from '../src/environment/geographicTileDecode.js';
import {
  canUseGeographicTileWorker,
  decodeGeographicTileInWorker,
} from '../src/environment/geographicTileWorkerPool.js';

test('decodeGeographicTile handles empty inputs and rejects unknown kinds', () => {
  assert.deepEqual(decodeGeographicBuildingTile({ data: null, tile: { x: 0, y: 0 }, zoom: 14 }), {
    features: [],
    landmarks: [],
  });
  assert.deepEqual(decodeGeographicOverviewTile({ data: null, tile: { x: 0, y: 0 }, overviewZoom: 12, detailZoom: 14 }), {
    candidates: [],
  });
  assert.deepEqual(decodeGeographicRoadTile({ data: null, tile: { x: 0, y: 0 }, zoom: 13 }), {
    segments: [],
  });
  assert.throws(() => decodeGeographicTile({ kind: 'invalid' }), /Unknown geographic tile decode kind/);
});

test('decodeBridgeSpan and decodeRoadWidth match road classification rules', () => {
  assert.deepEqual(decodeBridgeSpan({ road_flags: '[{"values":["is_bridge"]}]', height: 24 }), {
    deck: true,
    skip: false,
    evidenced: true,
    height: 24,
  });
  assert.equal(decodeBridgeSpan({ road_flags: '[{"values":["is_tunnel"]}]' }).skip, true);
  assert.equal(decodeBridgeSpan({ level_rules: '[{"value":-1}]' }).skip, true);
  assert.equal(decodeRoadWidth({ class: 'motorway' }), 36);
  assert.equal(decodeRoadWidth({ class: 'primary', width_rules: '[{"value":18}]' }), 18);
  assert.equal(decodeRoadWidth({ class: 'unknown' }), 12);
});

test('geographicTileWorkerPool gracefully falls back when Worker is unavailable', async () => {
  assert.equal(canUseGeographicTileWorker(), false);
  assert.equal(await decodeGeographicTileInWorker({ kind: 'road', data: null }), null);
});
