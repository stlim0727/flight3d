import { buildSimpleOpenTerrainTileBuffers } from './openWorldTileGeometryData.js';
import { decodeTerrarium, repairElevationSpikes } from './openWorldElevationData.js';
import { computeChamferShoreDistance } from './shoreDistanceMath.js';
import { decodeWaterMaskData } from './openWorldWaterMaskData.js';
import { computeDemShadowHalfData } from './terrainDemShadowMath.js';

self.addEventListener('message', event => {
  const { id, payload } = event.data || {};
  try {
    if (payload?.kind === 'decodeTerrarium') {
      const result = repairElevationSpikes(decodeTerrarium(payload.rgba));
      self.postMessage({ id, ok: true, result }, [result.buffer]);
      return;
    }
    if (payload?.kind === 'chamferShoreDistance') {
      const result = computeChamferShoreDistance(
        payload.mask, payload.size, payload.cellMeters, payload.maxDistM,
      );
      self.postMessage({ id, ok: true, result }, [result.buffer]);
      return;
    }
    if (payload?.kind === 'decodeWaterMask') {
      const result = decodeWaterMaskData(payload.data, payload.samples);
      self.postMessage({ id, ok: true, result }, [result.mask.buffer]);
      return;
    }
    if (payload?.kind === 'demShadowAtlas') {
      const result = computeDemShadowHalfData(
        payload.entries, payload.originX, payload.originZ, payload.span, payload.size,
      );
      self.postMessage({ id, ok: true, result }, [result.buffer]);
      return;
    }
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
