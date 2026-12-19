import { decodeGeographicTile } from './geographicTileDecode.js';

self.addEventListener('message', event => {
  const { id, payload } = event.data || {};
  try {
    const result = decodeGeographicTile(payload);
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});
