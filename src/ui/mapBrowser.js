// Web Mercator helpers for the lobby's global map. Pure: no DOM.
export const MAP_WIDTH = 1024;
export const MAP_HEIGHT = 1024;
export const MAP_BOUNDS = Object.freeze({ west: -180, east: 180, south: -85.0511, north: 85.0511 });
const MAX_LATITUDE = MAP_BOUNDS.north;

/** Fold an unwrapped SVG x (from panning) into the canonical world copy. */
export function wrapMapX(x) {
  if (!Number.isFinite(x)) return null;
  return ((x % MAP_WIDTH) + MAP_WIDTH) % MAP_WIDTH;
}

/** Place a world x in the repeating copy nearest a reference x. */
export function unwrapMapX(worldX, referenceX) {
  if (![worldX, referenceX].every(Number.isFinite)) return worldX;
  return worldX + Math.round((referenceX - worldX) / MAP_WIDTH) * MAP_WIDTH;
}

export function projectToMap(latitude, longitude) {
  if (![latitude, longitude].every(Number.isFinite) || longitude < MAP_BOUNDS.west || longitude > MAP_BOUNDS.east) return null;
  const x = ((longitude - MAP_BOUNDS.west) / (MAP_BOUNDS.east - MAP_BOUNDS.west)) * MAP_WIDTH;
  const limited = Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude));
  const sine = Math.sin(limited * Math.PI / 180);
  const y = (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * MAP_HEIGHT;
  if (![x, y].every(Number.isFinite) || x < 0 || x > MAP_WIDTH || y < 0 || y > MAP_HEIGHT) return null;
  return { x, y };
}

export function mapCoordinates(x, y) {
  const wrappedX = wrapMapX(x);
  if (wrappedX === null || !Number.isFinite(y) || y < 0 || y > MAP_HEIGHT) return null;
  const longitude = MAP_BOUNDS.west + (wrappedX / MAP_WIDTH) * (MAP_BOUNDS.east - MAP_BOUNDS.west);
  const latitude = Math.atan(Math.sinh(Math.PI - (y / MAP_HEIGHT) * 2 * Math.PI)) * 180 / Math.PI;
  return { latitude, longitude };
}

/** Return a viewBox centred on a place at a tile zoom level, clamped to the world. */
export function mapViewBoxFor(latitude, longitude, zoom = 6) {
  const point = projectToMap(latitude, longitude);
  if (!point) return `0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`;
  const level = Number.isFinite(zoom) ? Math.max(0, Math.min(12, Math.round(zoom))) : 6;
  const width = MAP_WIDTH / 2 ** level;
  const height = MAP_HEIGHT / 2 ** level;
  const x = Math.max(0, Math.min(MAP_WIDTH - width, point.x - width / 2));
  const y = Math.max(0, Math.min(MAP_HEIGHT - height, point.y - height / 2));
  return `${x} ${y} ${width} ${height}`;
}

/** Grow a viewBox to match the displayed map's aspect ratio, keeping its centre. */
export function fitMapViewBoxToAspect(viewBox, aspect) {
  const values = String(viewBox).split(/\s+/).map(Number);
  const [x, y, width, height] = values;
  if (values.length !== 4 || ![x, y, width, height, aspect].every(Number.isFinite)
    || width <= 0 || height <= 0 || aspect <= 0) return viewBox;
  let nextWidth;
  let nextHeight;
  if (width / height > aspect) {
    nextHeight = Math.min(MAP_HEIGHT, width / aspect);
    nextWidth = Math.min(MAP_WIDTH, nextHeight * aspect);
    nextHeight = nextWidth / aspect;
  } else {
    nextWidth = Math.min(MAP_WIDTH, height * aspect);
    nextHeight = Math.min(MAP_HEIGHT, nextWidth / aspect);
    nextWidth = nextHeight * aspect;
  }
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  const nextX = centerX - nextWidth / 2;
  const nextY = Math.max(0, Math.min(MAP_HEIGHT - nextHeight, centerY - nextHeight / 2));
  return `${nextX.toFixed(2)} ${nextY.toFixed(2)} ${nextWidth.toFixed(2)} ${nextHeight.toFixed(2)}`;
}

/**
 * Keep map markers at a readable, tappable size at every zoom. Marker paths are
 * 14 SVG units wide, so a 160-unit viewBox width draws them about 29 px across
 * in the lobby's 334 px mobile map; the same ratio holds when zoomed in.
 */
export function markerScaleForViewBoxWidth(width) {
  return Number.isFinite(width) && width > 0 ? Math.max(width / 160, 0.001) : 0.001;
}

/**
 * Collapse nearby projected markers into one group per dense area. The radius
 * scales with the viewBox, so a cluster covers the same screen area at any zoom.
 */
export function clusterMapPoints(points, viewBoxWidth) {
  const radius = markerScaleForViewBoxWidth(viewBoxWidth) * 28;
  const invRadius = 1 / radius;
  const clusters = [];
  const grid = new Map();
  const addToGrid = (clusterIndex, x, y) => {
    const gx = Math.floor(x * invRadius);
    const gy = Math.floor(y * invRadius);
    const key = `${gx},${gy}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(clusterIndex);
  };
  for (const point of points) {
    if (![point?.x, point?.y].every(Number.isFinite)) continue;
    const gx = Math.floor(point.x * invRadius);
    const gy = Math.floor(point.y * invRadius);
    let cluster = null;
    for (let dx = -1; dx <= 1 && !cluster; dx += 1) {
      for (let dy = -1; dy <= 1 && !cluster; dy += 1) {
        const bucket = grid.get(`${gx + dx},${gy + dy}`);
        if (!bucket) continue;
        for (const index of bucket) {
          const candidate = clusters[index];
          if (Math.hypot(candidate.x - point.x, candidate.y - point.y) <= radius) {
            cluster = candidate;
            break;
          }
        }
      }
    }
    if (!cluster) {
      const index = clusters.length;
      clusters.push({ x: point.x, y: point.y, places: [point.place] });
      addToGrid(index, point.x, point.y);
      continue;
    }
    const count = cluster.places.length + 1;
    cluster.x = (cluster.x * cluster.places.length + point.x) / count;
    cluster.y = (cluster.y * cluster.places.length + point.y) / count;
    cluster.places.push(point.place);
  }
  return clusters;
}
