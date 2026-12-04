import { validateAddonManifest } from './addonContract.js';

function freezeCopy(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return Object.freeze(value.map(freezeCopy));
  const copy = {};
  for (const [key, item] of Object.entries(value)) {
    copy[key] = freezeCopy(item);
  }
  return Object.freeze(copy);
}

/**
 * Bind a pinned `vessel` addon manifest from a resolved profile into a frozen
 * runtime descriptor (hull dimensions, GLB model, optional flightDeck spec).
 */
export function vesselPackFromProfile(profile, packId, { coreVersion } = {}) {
  const pin = profile?.pins?.find(entry => entry.id === packId);
  if (!pin) throw new Error(`profile does not pin ${packId}`);
  const manifest = pin.manifest;
  const result = validateAddonManifest(manifest, { coreVersion });
  if (!result.ok) throw new Error(`invalid pinned addon: ${result.errors.join('; ')}`);
  if (manifest.id !== packId || manifest.version !== pin.version) {
    throw new Error(`pinned manifest identity mismatch for ${packId}`);
  }
  if (!manifest.vessel) throw new Error(`${packId} is not a vessel addon`);
  const vessel = manifest.vessel;
  if (!/^https?:\/\//.test(vessel.model?.url ?? '')) {
    throw new Error('vessel model URL must be absolute http(s)');
  }
  return Object.freeze({
    id: vessel.id,
    packId,
    version: pin.version,
    sha256: pin.sha256,
    name: vessel.name ?? vessel.id,
    lengthM: vessel.lengthM,
    beamM: vessel.beamM,
    heightM: vessel.heightM,
    model: Object.freeze({ ...vessel.model }),
    collisionBoxes: freezeCopy(vessel.collisionBoxes ?? []),
    flightDeck: vessel.flightDeck ? freezeCopy(vessel.flightDeck) : null,
    antiAir: vessel.antiAir ? freezeCopy(vessel.antiAir) : null,
  });
}

/** Return all vessel descriptors pinned by a resolved addon pack. */
export function pinnedAddonVesselList(pack) {
  if (Array.isArray(pack?.vessels) && pack.vessels.length > 0) return pack.vessels;
  return pack?.vessel ? [pack.vessel] : [];
}
