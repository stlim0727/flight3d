// Recently visited airports, cruise points and built-in regions for the lobby map UI.
// Stored locally as user data: validate on read and write, and never let unavailable
// browser storage break the current session.
export const RECENT_PLACES_KEY = 'flight3d.recentPlaces.v1';

const MAX_RECENT_PLACES = 12;
const MAX_TEXT_LENGTH = 120;
const VALID_KINDS = new Set(['airport', 'point', 'region']);

function safeStorage(storage) {
  try { return storage === undefined ? globalThis.localStorage : storage; }
  catch { return null; }
}

function isNonEmptyText(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TEXT_LENGTH;
}

function isInRange(value, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function validateRecentPlace(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!VALID_KINDS.has(value.kind)) return null;
  const id = value.id ?? value.code;
  const label = value.label ?? value.name ?? id;
  if (!isNonEmptyText(id) || !isNonEmptyText(label)) return null;

  const entry = {
    kind: value.kind,
    id,
    label,
  };
  if (value.kind !== 'region') {
    if (!isInRange(value.latitude, -90, 90) || !isInRange(value.longitude, -180, 180)) return null;
    entry.latitude = value.latitude;
    entry.longitude = value.longitude;
  } else {
    if (isInRange(value.latitude, -90, 90)) entry.latitude = value.latitude;
    if (isInRange(value.longitude, -180, 180)) entry.longitude = value.longitude;
    if (typeof value.nameKey === 'string' && value.nameKey.length <= MAX_TEXT_LENGTH) {
      entry.nameKey = value.nameKey;
    }
  }
  for (const field of ['code', 'iata', 'addonId', 'scenarioId', 'scenarioPackId']) {
    if (typeof value[field] === 'string' && value[field].length > 0 && value[field].length <= MAX_TEXT_LENGTH) {
      entry[field] = value[field];
    }
  }
  for (const field of ['altitudeM', 'headingDeg', 'elevationM']) {
    if (typeof value[field] === 'number' && Number.isFinite(value[field])) {
      entry[field] = value[field];
    }
  }
  if (typeof value.tileId === 'string' && /^\d{1,2}-\d{1,2}$/.test(value.tileId)) {
    entry.tileId = value.tileId;
  }
  return entry;
}

/** Stable identity for a recently visited airport, cruise point or region. */
export function recentPlaceKey(place) {
  const base = `${place?.kind}:${place?.id ?? place?.code}`;
  if (place?.addonId) return `${base}@${place.addonId}${place.scenarioId ? `#${place.scenarioId}` : ''}`;
  return base;
}

function normalizeRecentPlaces(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  const seen = new Set();
  for (const entry of value) {
    const place = validateRecentPlace(entry);
    if (!place) continue;
    const key = recentPlaceKey(place);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(place);
    if (result.length >= MAX_RECENT_PLACES) break;
  }
  return result;
}

function persist(places, storage) {
  try { safeStorage(storage)?.setItem(RECENT_PLACES_KEY, JSON.stringify(places)); }
  catch { /* Storage is optional; keep the current session usable. */ }
}

/** Read the recent places list, dropping anything malformed, duplicated or over the cap. */
export function loadRecentPlaces(storage) {
  try {
    const raw = safeStorage(storage)?.getItem(RECENT_PLACES_KEY);
    if (raw === null || raw === undefined) return [];
    const parsed = JSON.parse(raw);
    return normalizeRecentPlaces(Array.isArray(parsed) ? parsed : parsed?.places);
  } catch { return []; }
}

/** Replace the recent places list with a validated, deduplicated, capped copy. */
export function saveRecentPlaces(places, storage) {
  const normalized = normalizeRecentPlaces(places);
  persist(normalized, storage);
  return normalized;
}

/** Move a visited place to the front of the recent list and persist it. */
export function recordRecentPlace(place, storage) {
  const candidate = validateRecentPlace(place);
  const current = loadRecentPlaces(storage);
  if (!candidate) return current;
  const key = recentPlaceKey(candidate);
  const next = [candidate, ...current.filter(entry => recentPlaceKey(entry) !== key)].slice(0, MAX_RECENT_PLACES);
  persist(next, storage);
  return next;
}
