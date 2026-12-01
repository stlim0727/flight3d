/** Small, read-only surface shared with addon-provided mission adapters.
 * Adapters receive this explicitly; they never import core internals by path.
 */
import * as THREE from 'three';
import { Atmosphere } from '../physics/Atmosphere.js';
import { solveTrim } from '../physics/TrimSolver.js';
import { wgs84ToLocal } from '../geospatial/TileCoordinateSystem.js';
import {
  createCarrierTrapState, effectiveCarrierTrapLimits, updateCarrierTrap,
} from './carrierTrap.js';

const RAD = Math.PI / 180;

function attitudeFromQuaternion(quaternion) {
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion);
  const euler = new THREE.Euler().setFromQuaternion(quaternion, 'YXZ');
  return {
    headingDeg: (Math.atan2(forward.x, -forward.z) / RAD + 360) % 360,
    pitchDeg: euler.x / RAD,
    rollDeg: -euler.z / RAD,
  };
}
function setAttitude(quaternion, { headingDeg, pitchDeg = 0, rollDeg = 0 }) {
  quaternion.setFromEuler(new THREE.Euler(pitchDeg * RAD, -headingDeg * RAD, -rollDeg * RAD, 'YXZ'));
}

/** Make moving vessel decks the authoritative ground surface for physics.
 * The provider is validated once by the normal terrain-provider conformance
 * check and is safe to replace/clear while a mission is being released.
 */
export function installVesselDeckSurface(sim, addonVessels) {
  if (!sim || typeof addonVessels?.wrapTerrainHeight !== 'function'
    || typeof addonVessels?.deckSurfaceAt !== 'function') {
    throw new TypeError('invalid addon vessel deck surface');
  }
  const previous = sim.terrainProviderOverride ?? null;
  const heightAt = addonVessels.wrapTerrainHeight((x, z) => sim.currentTerrain?.getHeight(x, z) ?? 0);
  const provider = {
    kind: 'addon-flight-deck',
    source: addonVessels,
    visualRoot: null,
    getHeight: heightAt,
    // A flight deck is flat in the vessel frame; a level unit normal keeps the
    // contact model stable at the deck edge without sampling a moving texture.
    getNormal: () => ({ x: 0, y: 1, z: 0 }),
    getVelocity(x, z) {
      const deck = addonVessels.deckSurfaceAt(x, z);
      return deck?.deckVelocity ?? null;
    },
    // Outside the deck the provider is not authoritative, so paired ground
    // queries keep the real terrain normal instead of treating slopes as flat.
    isReady: (x, z) => Boolean(addonVessels.deckSurfaceAt(x, z)),
    update() {},
    dispose() {
      if (sim.terrainProviderOverride === provider) sim.terrainProviderOverride = previous;
    },
  };
  sim.terrainProviderOverride = provider;
  return provider;
}

export function clearVesselDeckSurface(sim, provider) {
  if (sim && provider && sim.terrainProviderOverride === provider) provider.dispose();
}

export const MISSION_ADAPTER_CORE_API = Object.freeze({
  carrierTrap: Object.freeze({
    createState: createCarrierTrapState,
    effectiveLimits: effectiveCarrierTrapLimits,
    update: updateCarrierTrap,
  }),
  geospatial: Object.freeze({ wgs84ToLocal }),
  physics: Object.freeze({ Atmosphere, solveTrim, attitudeFromQuaternion, setAttitude }),
  installVesselDeckSurface,
  clearVesselDeckSurface,
});
