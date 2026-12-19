import { buildSimpleOpenTerrainTileBuffers } from './openWorldTileGeometryData.js';

self.addEventListener('message', event => {
  const { id, payload } = event.data || {};
  try {
    const result = buildSimpleOpenTerrainTileBuffers(payload);
    const transfer = [
      result.position.buffer,
      result.normal.buffer,
      result.rawHeight.buffer,
      result.uv.buffer,
      result.color.buffer,
      result.terrainWet.buffer,
      result.index.buffer,
    ];
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (error) {
    self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});
