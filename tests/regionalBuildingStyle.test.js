import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_FACADE, resolveBuildingStyle as style } from '../src/geospatial/regionalBuildingStyle.js';

const songdo = { id: 'building-7', latitude: 37.39, longitude: 126.642 };
const jeju = { ...songdo, latitude: 33.461, longitude: 126.932 };
for (const [label, place, properties, min, max, shape] of [
  ['Songdo apartment', songdo, { class: 'apartments' }, 48, 96, 'flat'],
  ['Songdo warehouse', songdo, { class: 'warehouse' }, 5, 12, 'flat'],
  ['Songdo unknown use', songdo, {}, 6, 15, 'flat'],
  ['Jeju house', jeju, { subtype: 'residential', class: 'house' }, 3.2, 7, 'gabled'],
  ['Jeju unknown use', jeju, {}, 4, 10, 'flat'],
]) {
  test(label, () => {
    const result = style({ ...place, properties });
    assert.ok(result.heightM >= min && result.heightM < max);
    assert.equal(result.roofShape, shape);
    assert.match(result.roofColor, /^#[\da-f]{6}$/);
  });
}

test('uses each valid map attribute independently', () => {
  const resolve = properties => style({ ...jeju, properties: { class: 'house', ...properties } });
  const fallback = resolve({});
  assert.deepEqual(resolve({ height: 18, num_floors: 7, roof_color: 'invalid', roof_shape: 'unknown' }),
    { ...fallback, heightM: 18, floors: 7 });
  assert.deepEqual(resolve({ height: Infinity, num_floors: 2, roof_color: '#008000' }),
    { ...fallback, heightM: 6.4, roofColor: '#008000', floors: 2 });
  assert.deepEqual(resolve({ height: 1501, num_floors: -1, roof_shape: 'gabled', roof_color: 'blue' }),
    { ...fallback, roofShape: 'gabled', roofColor: '#0000ff' });
});

test('Seongsan small low-rise estimate respects known use, parts and explicit roofs', () => {
  const resolve = (properties, footprintAreaM2 = 100) => style({ ...jeju, properties, footprintAreaM2 });
  assert.deepEqual(resolve({}), { ...style(jeju), roofShape: 'gabled' });
  for (const properties of [{ height: 11 }, { roof_shape: 'flat' }, { subtype: 'civic' }, { has_parts: true }]) {
    assert.equal(resolve(properties).roofShape, 'flat');
  }
  assert.equal(resolve({}, 181).roofShape, 'flat');
  assert.equal(resolve({ roof_shape: 'hipped' }).roofShape, 'hipped');
});

test('outside either PoC uses the legacy material, 9 m and a flat roof', () => {
  for (const coords of [{ latitude: 33.5, longitude: 126.53 }, {}, { latitude: null, longitude: null }]) {
    assert.deepEqual(style({ ...coords, properties: { class: 'apartments' } }),
      { heightM: 9, roofColor: null, roofShape: 'flat', floors: null, facade: DEFAULT_FACADE });
  }
});

test('ID or canonical coordinates keep samples stable across independent reads', () => {
  const input = { ...jeju, properties: { class: 'house' } };
  assert.deepEqual(style(input), style({ ...structuredClone(input), longitude: input.longitude + 0.000001 }));
  const anonymous = { ...input, id: undefined };
  assert.deepEqual(style(anonymous), style(structuredClone(anonymous)));
  assert.notEqual(style(anonymous).heightM, style({ ...anonymous, latitude: anonymous.latitude + 0.0001 }).heightM);
  const colors = new Set(Array.from({ length: 100 }, (_, id) => style({ ...input, id }).roofColor));
  assert.deepEqual(colors, new Set(['#427aaf', '#56835d', '#bb7049']));
});

test('facade spacing follows the regional use profile', () => {
  const facade = (place, properties = {}) => style({ ...place, properties }).facade;
  assert.deepEqual(facade(songdo, { class: 'apartments' }), { bayM: 3.3, floorM: 2.9 });
  assert.deepEqual(facade(songdo, { class: 'warehouse' }), { bayM: 6, floorM: 4.5 });
  assert.deepEqual(facade(jeju, { class: 'house' }), { bayM: 3, floorM: 2.7 });
  assert.deepEqual(facade(jeju), { bayM: 3.4, floorM: 3 });
  assert.deepEqual(facade(songdo), DEFAULT_FACADE);
  assert.deepEqual(facade({ latitude: 0, longitude: 0 }), DEFAULT_FACADE);
  assert.equal(style(songdo).floors, null);
});
