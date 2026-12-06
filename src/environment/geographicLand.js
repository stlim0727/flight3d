/**
 * Whether a geographic layer (buildings, green space, roads) may place ground
 * features at a point.
 *
 * The streamed DEM fills the sea with 0 m, but it also reports 0 m over land
 * reclaimed after the survey, such as central Songdo. Where the surface knows
 * mapped water at the point (`isWater` returns a boolean), that decides. Only
 * where no water mask covers the point does sea level and below count as sea.
 */
export function isGeographicLand(terrain, x, z, height) {
  if (!Number.isFinite(height)) return false;
  const water = terrain.isWater?.(x, z);
  if (typeof water === 'boolean') return !water;
  return height > 0;
}
