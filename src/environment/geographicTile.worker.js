import { decodeGeographicTile } from './geographicTileDecode.js';
import { buildBuildingGeometryBuffers } from './geographicBuildingGeometryData.js';

self.addEventListener('message', event => {
  const { id, payload } = event.data || {};
  try {
    if (payload?.kind === 'buildingGeometry') {
      const result = buildBuildingGeometryBuffers(payload);
      const transfer = [];
      for (const tier of result.tiers) {
        if (!tier) continue;
        transfer.push(
          tier.position.buffer,
          tier.normal.buffer,
          tier.uv.buffer,
          tier.cityFacadeMetric.buffer,
          tier.color.buffer,
        );
      }
      self.postMessage({ id, ok: true, result }, transfer);
      return;
    }
    const result = decodeGeographicTile(payload);
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});
