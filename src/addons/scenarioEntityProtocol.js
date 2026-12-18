import { isChecksumOptionalUrl, isLoopbackAddonUrl } from './addonChecksumPolicy.js';

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_ASSETS = 8;
const MAX_OPERATIONS = 64;

export const ENTITY_CAPABILITIES = Object.freeze(['entities.spawn', 'entities.setPose', 'entities.despawn']);

function validAsset(asset) {
  if (!asset || typeof asset.id !== 'string' || !ID.test(asset.id)
    || typeof asset.url !== 'string') return false;
  if (asset.sha256 === undefined || asset.sha256 === null) {
    if (!isChecksumOptionalUrl(asset.url)) return false;
  } else if (typeof asset.sha256 !== 'string' || !SHA256.test(asset.sha256)) {
    return false;
  }
  try {
    const url = new URL(asset.url);
    if ((url.protocol !== 'https:' && !isLoopbackAddonUrl(asset.url)) || url.username || url.password) return false;
  } catch {
    return false;
  }
  if (asset.transform === undefined) return true;
  const t = asset.transform;
  if (!t || typeof t !== 'object' || Array.isArray(t)) return false;
  const triple = (value, max) => Array.isArray(value) && value.length === 3 && value.every(n => bounded(n, max));
  return (t.position === undefined || triple(t.position, 100))
    && (t.rotationDeg === undefined || triple(t.rotationDeg, 360))
    && (t.scale === undefined || (Number.isFinite(t.scale) && t.scale > 0 && t.scale <= 100));
}

export function validateScriptEntityAssets(assets) {
  return Array.isArray(assets) && assets.length > 0 && assets.length <= MAX_ASSETS
    && assets.every(validAsset) && new Set(assets.map(asset => asset.id)).size === assets.length;
}

const bounded = (value, max) => Number.isFinite(value) && Math.abs(value) <= max;

function validatePose(pose) {
  if (!pose || ![pose.x, pose.y, pose.z].every(value => bounded(value, 1_000_000))) return null;
  const { headingDeg = 0, pitchDeg = 0, rollDeg = 0 } = pose;
  if (!bounded(headingDeg, 360) || !bounded(pitchDeg, 90) || !bounded(rollDeg, 180)) return null;
  return { x: pose.x, y: pose.y, z: pose.z, headingDeg, pitchDeg, rollDeg };
}

export function validateEntityOperations(operations, capabilities, assets) {
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > MAX_OPERATIONS) return null;
  const result = [];
  for (const operation of operations) {
    const { op, id, assetId, lerpSec = 0 } = operation ?? {};
    if (typeof id !== 'string' || !ID.test(id) || typeof op !== 'string' || !ENTITY_CAPABILITIES.includes(`entities.${op}`)
      || !capabilities.includes(`entities.${op}`)) return null;
    if (op === 'despawn') {
      result.push({ op, id });
      continue;
    }
    const pose = validatePose(operation.pose);
    if (!pose) return null;
    if (op === 'spawn') {
      if (typeof assetId !== 'string' || !assets.some(asset => asset.id === assetId)) return null;
      result.push({ op, id, assetId, pose });
    } else {
      if (!Number.isFinite(lerpSec) || lerpSec < 0 || lerpSec > 5) return null;
      result.push({ op, id, pose, lerpSec });
    }
  }
  return result;
}
