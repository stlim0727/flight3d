import assert from 'node:assert/strict';
import test from 'node:test';
import { PbfWriter } from 'pbf';
import { decodeWaterMaskData, isWaterPolygon, sampleWaterMask, WATER_MASK_SAMPLES, waterMaskSize } from '../src/environment/openWorldWaterMaskData.js';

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
  const { mask, lakes, alphaOnly } = decodeWaterMaskData(lakePbf, 64, { createCanvas: () => fakeCanvas });
  assert.equal(alphaOnly, true);
  assert.equal(mask.length, 64 * 64);
  assert.equal(mask[0], 255);
  assert.equal(mask.alphaOnly, true);
  assert.ok(ops.includes('fill:evenodd'));
  assert.equal(lakes.length, 1);
  assert.equal(lakes[0].rings.length, 1);

  ops.length = 0;
  const poolPbf = makeWaterTilePbf({ cls: 'swimming_pool', subtype: 'swimming_pool' });
  const pool = decodeWaterMaskData(poolPbf, 64, { createCanvas: () => fakeCanvas });
  assert.equal(ops.length, 0);
  assert.equal(pool.lakes.length, 0);
});

test('waterMaskSize and sampleWaterMask handle both 256 and 512 masks', () => {
  assert.equal(WATER_MASK_SAMPLES, 512);
  for (const size of [256, 512]) {
    const mask = new Uint8ClampedArray(size * size * 4);
    assert.equal(waterMaskSize(mask), size);
    // Mark east half wet
    for (let r = 0; r < size; r++) {
      for (let c = size / 2; c < size; c++) {
        mask[(r * size + c) * 4 + 3] = 255;
      }
    }
    assert.equal(sampleWaterMask(mask, 0.25, 0.5), false);
    assert.equal(sampleWaterMask(mask, 0.75, 0.5), true);
  }
  assert.equal(waterMaskSize(null), 0);
  assert.equal(sampleWaterMask(null, 0.5, 0.5), false);
});
