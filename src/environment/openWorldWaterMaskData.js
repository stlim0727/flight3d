import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { readLakeFeatures } from './lakeSurfaces.js';

export function isWaterPolygon(feature) {
  return feature.type === 3 && !feature.properties.is_intermittent
    && feature.properties.class !== 'swimming_pool';
}

function defaultCreateCanvas(size) {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(size, size);
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    return canvas;
  }
  return null;
}

/**
 * Decode an Overture water vector tile (PBF) into a `size × size` RGBA mask
 * (alpha >= 128 means wet) plus lake polygon records for level flattening.
 * Safe to call inside a Web Worker when OffscreenCanvas is available.
 */
export function decodeWaterMaskData(data, size, { createCanvas = defaultCreateCanvas } = {}) {
  const canvas = createCanvas(size);
  if (!canvas) {
    throw new Error('No 2D canvas available for water mask rasterization');
  }
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const layer = new VectorTile(new PbfReader(data)).layers.water;
  const count = layer?.length ?? 0;
  for (let i = 0; i < count; i++) {
    const feature = layer.feature(i);
    if (!isWaterPolygon(feature)) continue;
    const scale = size / feature.extent;
    context.beginPath();
    for (const ring of feature.loadGeometry()) {
      if (!ring.length) continue;
      context.moveTo(ring[0].x * scale, ring[0].y * scale);
      for (let j = 1; j < ring.length; j++) context.lineTo(ring[j].x * scale, ring[j].y * scale);
      context.closePath();
    }
    context.fill('evenodd');
  }
  const mask = context.getImageData(0, 0, size, size).data;
  const lakes = readLakeFeatures(layer, isWaterPolygon);
  return { mask, lakes };
}
