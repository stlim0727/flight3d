import assert from 'node:assert/strict';
import test from 'node:test';
import { PbfWriter } from 'pbf';
import { decodeWaterMaskData, isWaterPolygon } from '../src/environment/openWorldWaterMaskData.js';

function makeWaterTilePbf({ isIntermittent = false, cls = 'ocean', subtype = 'ocean', extent = 4096 } = {}) {
  // Minimal empty-water MVT tile with one polygon feature in the 'water' layer.
  const writeFeature = (_obj, pbf) => {
    pbf.writeVarintField(1, 1); // id
    pbf.writePackedVarint(2, [0, 0, 1, 1, 2, 2]); // tags -> class, subtype, is_intermittent
    pbf.writeVarintField(3, 3); // POLYGON
    // MoveTo(0,0), LineTo(100,0), LineTo(0,100), ClosePath
    pbf.writePackedVarint(4, [9, 0, 0, 18, 200, 0, 0, 200, 15]);
  };
  const writeVal = (value, pbf) => {
    if (typeof value === 'boolean') pbf.writeBooleanField(7, value);
    else pbf.writeStringField(1, value);
  };
  const writeLayer = (_obj, pbf) => {
    pbf.writeVarintField(15, 2); // version
    pbf.writeStringField(1, 'water');
    pbf.writeMessage(2, writeFeature, null);
    for (const k of ['class', 'subtype', 'is_intermittent']) pbf.writeStringField(3, k);
    for (const v of [cls, subtype, isIntermittent]) pbf.writeMessage(4, writeVal, v);
    pbf.writeVarintField(5, extent);
  };
  const pbf = new PbfWriter();
  pbf.writeMessage(3, writeLayer, null);
  return pbf.finish();
}

test('isWaterPolygon excludes intermittent water and swimming pools', () => {
  assert.equal(isWaterPolygon({ type: 3, properties: { class: 'ocean' } }), true);
  assert.equal(isWaterPolygon({ type: 2, properties: { class: 'river' } }), false);
  assert.equal(isWaterPolygon({ type: 3, properties: { class: 'ocean', is_intermittent: true } }), false);
  assert.equal(isWaterPolygon({ type: 3, properties: { class: 'swimming_pool' } }), false);
});

test('decodeWaterMaskData rasterizes water polygons and extracts lakes using injected canvas', () => {
  const ops = [];
  const maskData = new Uint8ClampedArray(64 * 64 * 4);
  maskData[3] = 255;
  const fakeCanvas = {
    getContext: () => ({
      beginPath: () => ops.push('begin'),
      moveTo: () => ops.push('move'),
      lineTo: () => ops.push('line'),
      closePath: () => ops.push('close'),
      fill: mode => ops.push(`fill:${mode}`),
      getImageData: () => ({ data: maskData }),
    }),
  };

  const lakePbf = makeWaterTilePbf({ cls: 'lake', subtype: 'lake' });
  const { mask, lakes } = decodeWaterMaskData(lakePbf, 64, { createCanvas: () => fakeCanvas });
  assert.equal(mask, maskData);
  assert.ok(ops.includes('fill:evenodd'));
  assert.equal(lakes.length, 1);
  assert.equal(lakes[0].rings.length, 1);

  ops.length = 0;
  const poolPbf = makeWaterTilePbf({ cls: 'swimming_pool', subtype: 'swimming_pool' });
  const pool = decodeWaterMaskData(poolPbf, 64, { createCanvas: () => fakeCanvas });
  assert.equal(ops.length, 0);
  assert.equal(pool.lakes.length, 0);
});
