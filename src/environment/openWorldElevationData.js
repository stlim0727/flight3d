const samples = 256;
const isolatedHeightDelta = 180;

export function decodeTerrarium(rgba) {
  const heights = new Float32Array(rgba.length / 4);
  for (let i = 0, j = 0; i < heights.length; i++, j += 4) {
    heights[i] = rgba[j] * 256 + rgba[j + 1] + rgba[j + 2] / 256 - 32768;
  }
  return heights;
}

export function repairElevationSpikes(heights) {
  const repaired = heights.slice();
  const neighbors = [];
  // Pass 1: single-pixel isolated spikes across the full raster (including the
  // outer 2-pixel band). Read from the original raster so a repair cannot
  // propagate through nearby samples or depend on tile order.
  for (let row = 0; row < samples; row++) {
    for (let col = 0; col < samples; col++) {
      // Preserve the established even-grid filter inside the tile; inspect
      // outer-band (edge/near-edge) and odd native samples with immediate neighbors.
      const onOuterBand = row < 2 || row >= samples - 2 || col < 2 || col >= samples - 2;
      const sampleStep = onOuterBand || row % 2 || col % 2 ? 1 : 2;
      const index = row * samples + col;
      const height = heights[index];
      let lower = 0, higher = 0;
      neighbors.length = 0;
      for (let dy = -sampleStep; dy <= sampleStep; dy += sampleStep) {
        const nr = row + dy;
        if (nr < 0 || nr >= samples) continue;
        for (let dx = -sampleStep; dx <= sampleStep; dx += sampleStep) {
          if (dx === 0 && dy === 0) continue;
          const nc = col + dx;
          if (nc < 0 || nc >= samples) continue;
          const neighbor = heights[nr * samples + nc];
          neighbors.push(neighbor);
          if (height - neighbor > isolatedHeightDelta) lower++;
          if (neighbor - height > isolatedHeightDelta) higher++;
        }
      }
      const consensus = Math.ceil(neighbors.length * 0.75);
      if (lower < consensus && higher < consensus) continue;
      neighbors.sort((a, b) => a - b);
      const middle = Math.floor(neighbors.length / 2);
      repaired[index] = neighbors.length % 2
        ? neighbors[middle]
        : (neighbors[middle - 1] + neighbors[middle]) / 2;
    }
  }

  // Pass 2: multi-pixel DEM blunder/ringing clusters (e.g. AWS Terrarium
  // coastal resampling ringing with adjacent +100..950 m spikes and -30..-800 m pits).
  const ringRadius = 4;
  const clusterMarginMin = 50;
  const oppositeFactor = 0.25;
  const ringingWindow = ringRadius - 1;
  const pass1 = repaired.slice();
  const flagged = new Uint8Array(samples * samples);
  const ring = [];
  const candidates = [];
  for (let pass = 0; pass < 3; pass++) {
    flagged.fill(0);
    candidates.length = 0;
    for (let row = 0; row < samples; row++) {
      for (let col = 0; col < samples; col++) {
        const index = row * samples + col;
        const height = repaired[index];
        // Fast O(1) Laplacian/curvature gate: skip smooth/linear slopes even if steep.
        let sum = 0;
        let neighborCount = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const nr = row + dy;
          if (nr < 0 || nr >= samples) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nc = col + dx;
            if (nc < 0 || nc >= samples) continue;
            sum += repaired[nr * samples + nc];
            neighborCount++;
          }
        }
        if (neighborCount === 0 || Math.abs(height - sum / neighborCount) < clusterMarginMin * 0.4) continue;
        ring.length = 0;
        for (let d = -ringRadius; d <= ringRadius; d++) {
          const nrTop = row - ringRadius;
          const nrBot = row + ringRadius;
          const ncLeft = col - ringRadius;
          const ncRight = col + ringRadius;
          if (nrTop >= 0 && col + d >= 0 && col + d < samples) ring.push(repaired[nrTop * samples + col + d]);
          if (nrBot < samples && col + d >= 0 && col + d < samples) ring.push(repaired[nrBot * samples + col + d]);
          if (d > -ringRadius && d < ringRadius) {
            if (ncLeft >= 0 && row + d >= 0 && row + d < samples) ring.push(repaired[(row + d) * samples + ncLeft]);
            if (ncRight < samples && row + d >= 0 && row + d < samples) ring.push(repaired[(row + d) * samples + ncRight]);
          }
        }
        if (ring.length < 8) continue;
        ring.sort((a, b) => a - b);
        const trim = Math.min(2, Math.floor(ring.length / 8));
        const low = ring[trim];
        const high = ring[ring.length - 1 - trim];
        const margin = Math.max(clusterMarginMin, (high - low) * 0.5);
        if (height <= high + margin && height >= low - margin) continue;
        // Require opposite-sign overshoot within the local window (true ringing).
        // Check against the pre-Pass-2 raster so repairing an extreme spike/pit
        // in pass 0 does not erase the evidence for adjacent medium spikes.
        let hasOpposite = false;
        const needLow = height > high + margin;
        for (let dr = -ringingWindow; dr <= ringingWindow && !hasOpposite; dr++) {
          const nr = row + dr;
          if (nr < 0 || nr >= samples) continue;
          for (let dc = -ringingWindow; dc <= ringingWindow; dc++) {
            const nc = col + dc;
            if (nc < 0 || nc >= samples) continue;
            const value = pass1[nr * samples + nc];
            if (needLow ? value < low - margin * oppositeFactor : value > high + margin * oppositeFactor) {
              hasOpposite = true;
              break;
            }
          }
        }
        if (hasOpposite) {
          flagged[index] = 1;
          candidates.push(index);
        }
      }
    }
    if (!candidates.length) break;
    const next = repaired.slice();
    for (const index of candidates) {
      const row = Math.floor(index / samples);
      const col = index % samples;
      neighbors.length = 0;
      for (let dr = -ringRadius; dr <= ringRadius; dr++) {
        const nr = row + dr;
        if (nr < 0 || nr >= samples) continue;
        for (let dc = -ringRadius; dc <= ringRadius; dc++) {
          const nc = col + dc;
          if (nc < 0 || nc >= samples || flagged[nr * samples + nc]) continue;
          if (Math.max(Math.abs(dr), Math.abs(dc)) < 2) continue;
          neighbors.push(repaired[nr * samples + nc]);
        }
      }
      if (!neighbors.length) continue;
      neighbors.sort((a, b) => a - b);
      const middle = Math.floor(neighbors.length / 2);
      next[index] = neighbors.length % 2
        ? neighbors[middle]
        : (neighbors[middle - 1] + neighbors[middle]) / 2;
    }
    repaired.set(next);
  }
  return repaired;
}
