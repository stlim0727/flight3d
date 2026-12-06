import { Color } from 'three';

// Inclusive WGS84 PoC bounds. Heights are visual estimates in metres.
// facade: window bay width and untagged floor-to-floor height, in metres.
export const DEFAULT_FACADE = Object.freeze({ bayM: 3.75, floorM: 3 });
const neutral = [['#aaa7a1', 3], ['#888b89', 2]];
const regions = [
  {
    bounds: [126.61, 37.36, 126.68, 37.42], // Songdo
    general: { height: [6, 15], colors: neutral, shape: 'flat' },
    uses: {
      apartments: { height: [48, 96], colors: neutral, shape: 'flat', facade: { bayM: 3.3, floorM: 2.9 } },
      warehouse: { height: [5, 12], colors: [['#8597a3', 3], ['#a6a6a2', 2]], shape: 'flat',
        facade: { bayM: 6, floorM: 4.5 } },
    },
  },
  {
    bounds: [126.919, 33.454, 126.94, 33.476], // Seongsan-ri village, Jeju
    inferSmallGables: true,
    general: { height: [4, 10], colors: neutral, shape: 'flat', facade: { bayM: 3.4, floorM: 3 } },
    uses: {
      house: { height: [3.2, 7], colors: [['#427aaf', 4], ['#56835d', 4], ['#bb7049', 2]], shape: 'gabled',
        facade: { bayM: 3, floorM: 2.7 } },
    },
  },
];
export const regionalBuildingBounds = regions.map(region => region.bounds);
const shapes = new Set([
  'flat', 'gabled', 'hipped', 'half_hipped', 'pyramidal', 'gambrel', 'mansard',
  'dome', 'onion', 'round', 'skillion', 'saltbox', 'sawtooth', 'spherical',
]);

function mappedColor(value) {
  if (typeof value !== 'string') return null;
  const color = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(color)) return color;
  if (/^#[0-9a-f]{3}$/.test(color)) return '#' + [...color.slice(1)].map(ch => ch + ch).join('');
  return Object.hasOwn(Color.NAMES, color) ? '#' + Color.NAMES[color].toString(16).padStart(6, '0') : null;
}

// FNV-1a with a final avalanche to decorrelate neighbouring numeric IDs.
function fraction(seed) {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  return ((hash ^ (hash >>> 13)) >>> 0) / 0x100000000;
}

function weightedColor(colors, roll) {
  let remaining = roll * colors.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [color, weight] of colors) {
    remaining -= weight;
    if (remaining < 0) return color;
  }
}

// Pass the canonical building location (not a clipped tile centroid).
// A null roofColor leaves the existing roof material tint intact.
export function resolveBuildingStyle({ latitude, longitude, id, properties = {}, footprintAreaM2 }) {
  const region = Number.isFinite(latitude) && Number.isFinite(longitude)
    && regions.find(({ bounds: [west, south, east, north] }) =>
      longitude >= west && longitude <= east && latitude >= south && latitude <= north);
  const use = [properties.class, properties.subtype].find(key => region && Object.hasOwn(region.uses, key));
  const profile = region && (use ? region.uses[use] : region.general);
  const key = id ?? properties.id;
  const seed = key == null || key === '' ? `geo:${latitude},${longitude}` : `id:${key}`;
  const { height, num_floors: tagFloors, roof_shape: shape } = properties;
  const floors = Number.isFinite(tagFloors) && tagFloors > 0 && tagFloors <= 300 ? tagFloors : null;
  let heightM;
  if (Number.isFinite(height) && height > 0 && height <= 1500) heightM = height;
  else if (floors) heightM = floors * 3.2;
  else if (profile) {
    const [min, max] = profile.height;
    heightM = min + fraction(seed + '/height') * (max - min);
  } else heightM = 9;
  // Most Seongsan footprints lack use tags. Treat a small low-rise footprint
  // of unknown use as a roof candidate without assigning it a residential color.
  const smallVillageBuilding = region?.inferSmallGables && !properties.class && !properties.subtype
    && !properties.has_parts && heightM <= 10 && footprintAreaM2 >= 25 && footprintAreaM2 <= 180;
  return {
    heightM,
    roofColor: mappedColor(properties.roof_color) ?? (profile ? weightedColor(profile.colors, fraction(seed + '/color')) : null),
    roofShape: shapes.has(shape) ? shape : (smallVillageBuilding ? 'gabled' : profile?.shape ?? 'flat'),
    // A valid tag is kept even when an explicit height wins, so walls can show it.
    floors,
    facade: profile?.facade ?? DEFAULT_FACADE,
  };
}
