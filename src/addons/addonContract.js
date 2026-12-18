import { validateScenarioScripts } from './scenarioScripts.js';
import {
  isChecksumOptionalUrl,
  isCommitPinnedAddonUrl,
  isLoopbackAddonUrl,
  shouldVerifyAddonChecksum,
} from './addonChecksumPolicy.js';
export {
  isChecksumOptionalUrl,
  isCommitPinnedAddonUrl,
  isLoopbackAddonUrl,
  shouldVerifyAddonChecksum,
};
import { isFormationPilotProfile } from './formationPilotProfile.js';
import { isBomberPilotProfile, isBomberStrike } from '../persona/SquadronBomber.js';
import { CARRIER_BEHAVIOR_CAPABILITIES } from '../arena/carrierBehaviorProtocol.js';
import {
  FLIGHT_UI_CONTROLLER_ABI_VERSION,
  FLIGHT_UI_CONTROLLER_KIND,
  MAX_PANEL_ACTIONS,
  isLocalizedTextValue,
  validateFlightUiActionDescriptor,
  validateFlightUiCapabilities,
} from './flightUiControllerProtocol.js';
export const ADDON_API_VERSION = '1.8.0';
export const ADDON_SCHEMA_VERSION = 1;
export const CATALOG_SCHEMA_VERSION = 1;
export const PROFILE_SCHEMA_VERSION = 1;

export const SUPPORTED_PACK_MODES = Object.freeze(['exclusive', 'additive']);
export const SUPPORTED_LOBBY_LAYOUTS = Object.freeze(['theater']);
export const SUPPORTED_HUD_PRESETS = Object.freeze(['ww2-prop', 'default']);
export const SUPPORTED_GUNSIGHTS = Object.freeze(['reflector-mk8', 'reflector', 'none']);
export const MAX_AA_MOUNTS = 64;

export const BUILTIN_AIRCRAFT_IDS = new Set(['B738', 'F16', 'C172']);

const ADDON_TYPES = new Set(['region', 'aircraft', 'scenario', 'vessel']);
const ADDON_ID = /^([a-z0-9][a-z0-9._-]*)\/(region|aircraft|scenario|vessel)\/([a-z0-9][a-z0-9._-]*)$/;
const AIRCRAFT_ADDON_ID = /^[a-z0-9][a-z0-9._-]*\/aircraft\/[a-z0-9][a-z0-9._-]*$/;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const IDENTIFIER = /^[a-z0-9][a-z0-9._-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const PLACEHOLDER_SHA256 = '0'.repeat(64);
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export function compareVersions(left, right) {
  const parse = (value, errors, label) => {
    if (typeof value !== 'string' || !VERSION.test(value)) {
      errors.push(`${label} must be a semantic version`);
      return { core: [0, 0, 0], prerelease: [] };
    }
    const [core, prerelease = ''] = value.split('+', 2)[0].split('-', 2);
    return { core: core.split('.').map(Number), prerelease: prerelease ? prerelease.split('.') : [] };
  };
  const errors = [];
  const leftParts = parse(left, errors, 'left version');
  const rightParts = parse(right, errors, 'right version');
  if (errors.length) throw new Error(errors.join('; '));
  for (let index = 0; index < 3; index++) {
    if (leftParts.core[index] !== rightParts.core[index]) return Math.sign(leftParts.core[index] - rightParts.core[index]);
  }
  const leftPre = leftParts.prerelease;
  const rightPre = rightParts.prerelease;
  if (leftPre.length === 0 && rightPre.length === 0) return 0;
  if (leftPre.length === 0) return 1;
  if (rightPre.length === 0) return -1;
  for (let index = 0; index < Math.min(leftPre.length, rightPre.length); index++) {
    const leftNumeric = /^\d+$/.test(leftPre[index]);
    const rightNumeric = /^\d+$/.test(rightPre[index]);
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    if (leftNumeric) {
      const delta = Number(leftPre[index]) - Number(rightPre[index]);
      if (delta !== 0) return Math.sign(delta);
    } else if (leftPre[index] !== rightPre[index]) {
      return leftPre[index] < rightPre[index] ? -1 : 1;
    }
  }
  return Math.sign(leftPre.length - rightPre.length);
}

export function addonApiVersionInRange(version, range) {
  if (!range || typeof range !== 'object' || typeof range.min !== 'string' || typeof range.maxExclusive !== 'string') {
    return false;
  }
  return compareVersions(version, range.min) >= 0 && compareVersions(version, range.maxExclusive) < 0;
}

function validBounds(bounds) {
  return bounds && typeof bounds === 'object'
    && [bounds.west, bounds.south, bounds.east, bounds.north].every(Number.isFinite)
    && bounds.west < bounds.east && bounds.south < bounds.north
    && bounds.west >= -180 && bounds.east <= 180 && bounds.south >= -90 && bounds.north <= 90;
}

function validAssetSet(assets, errors, label) {
  if (!Array.isArray(assets) || assets.length === 0) {
    errors.push(`${label} needs at least one declared asset`);
    return;
  }
  assets.forEach((asset, index) => validResource(asset, errors, `${label}[${index}]`));
}

function validateBuildingOverrides(overrides, errors, label) {
  if (overrides === undefined) return;
  if (!Array.isArray(overrides) || overrides.length === 0) {
    errors.push(`${label} must be a non-empty array`);
    return;
  }
  overrides.forEach((override, index) => {
    const where = `${label}[${index}]`;
    if (!override || typeof override !== 'object' || Array.isArray(override)) {
      errors.push(`${where} must be an object`);
      return;
    }
    const selectors = [override.id, override.overtureId, override.nameContains].filter(Boolean);
    if (selectors.length === 0 && !validBounds(override.bounds ?? null)) {
      errors.push(`${where} needs a selector (id, overtureId or nameContains) or bounds`);
    }
    if (selectors.length > 1) {
      errors.push(`${where} needs exactly one of id, overtureId or nameContains`);
    }
    if (override.bounds !== undefined && !validBounds(override.bounds)) errors.push(`${where} bounds are invalid`);
    if (!HEX_COLOR.test(override.material?.baseColor ?? '')) {
      errors.push(`${where} needs a baseColor`);
    }
    if (override.model) validResource(override.model, errors, `${where}.model`);
    if (override.collision !== undefined && !['replace', 'suppress'].includes(override.collision)) {
      errors.push(`${where}.collision must be replace or suppress`);
    }
  });
}

function validateRegionPalette(palette, errors) {
  if (palette === undefined) return;
  const deep = palette?.sea?.deepColor;
  const shallow = palette?.sea?.shallowColor;
  if (!HEX_COLOR.test(deep ?? '') || !HEX_COLOR.test(shallow ?? '')) {
    errors.push('region.palette.sea needs deepColor and shallowColor as #rrggbb');
  }
  if (palette?.sky?.hazeColor !== undefined && !HEX_COLOR.test(palette.sky.hazeColor)) {
    errors.push('region.palette.sky.hazeColor must be #rrggbb');
  }
  if (palette?.sea?.roughness !== undefined
    && (!Number.isFinite(palette.sea.roughness) || palette.sea.roughness < 0 || palette.sea.roughness > 1)) {
    errors.push('region.palette.sea.roughness must be between 0 and 1');
  }
  if (palette?.sea?.daylightScale !== undefined
    && (!Number.isFinite(palette.sea.daylightScale) || palette.sea.daylightScale < 0 || palette.sea.daylightScale > 3)) {
    errors.push('region.palette.sea.daylightScale must be between 0 and 3');
  }
}

function validateRegionBookmarks(bookmarks, errors) {
  if (bookmarks === undefined) return;
  if (!Array.isArray(bookmarks)) {
    errors.push('region.bookmarks must be an array');
    return;
  }
  bookmarks.forEach((bookmark, index) => {
    const where = `region.bookmarks[${index}]`;
    if (!IDENTIFIER.test(bookmark?.id ?? '') || typeof bookmark?.label !== 'string' || !bookmark.label.trim()) {
      errors.push(`${where} needs an id and label`);
    }
    if (!Number.isFinite(bookmark?.latitude) || bookmark.latitude < -90 || bookmark.latitude > 90
      || !Number.isFinite(bookmark?.longitude) || bookmark.longitude < -180 || bookmark.longitude > 180) {
      errors.push(`${where} needs WGS84 latitude and longitude`);
    }
    if (bookmark?.headingDeg !== undefined
      && (!Number.isFinite(bookmark.headingDeg) || bookmark.headingDeg < 0 || bookmark.headingDeg >= 360)) {
      errors.push(`${where}.headingDeg must be in [0, 360)`);
    }
    if (bookmark?.altitudeM !== undefined && (!Number.isFinite(bookmark.altitudeM) || bookmark.altitudeM < 0)) {
      errors.push(`${where}.altitudeM must be non-negative`);
    }
  });
}

function hasFiniteVector3(value) {
  if (Array.isArray(value)) {
    return value.length >= 3 && value.slice(0, 3).every(Number.isFinite);
  }
  return Boolean(value && typeof value === 'object'
    && Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z));
}

function validateMassProperties(massProps, errors) {
  if (massProps === undefined) return;
  if (!massProps || typeof massProps !== 'object' || Array.isArray(massProps)) {
    errors.push('aircraft.physics.massProperties must be an object');
    return;
  }
  for (const field of ['currentMassKg', 'emptyWeightKg', 'maxTakeoffWeightKg', 'Ixx', 'Iyy', 'Izz']) {
    if (massProps[field] !== undefined && (!Number.isFinite(massProps[field]) || massProps[field] <= 0)) {
      errors.push(`aircraft.physics.massProperties.${field} must be positive`);
    }
  }
  if (Number.isFinite(massProps.emptyWeightKg) && Number.isFinite(massProps.maxTakeoffWeightKg)
    && massProps.emptyWeightKg > massProps.maxTakeoffWeightKg) {
    errors.push('aircraft.physics.massProperties.emptyWeightKg must not exceed maxTakeoffWeightKg');
  }
}

function validateAerodynamics(aero, errors) {
  if (aero === undefined) return;
  if (!aero || typeof aero !== 'object' || Array.isArray(aero)) {
    errors.push('aircraft.physics.aerodynamics must be an object');
    return;
  }
  for (const field of ['wingspanM', 'wingAreaM2', 'clAlpha']) {
    if (aero[field] !== undefined && (!Number.isFinite(aero[field]) || aero[field] <= 0)) {
      errors.push(`aircraft.physics.aerodynamics.${field} must be positive`);
    }
  }
  if (aero.cd0 !== undefined && (!Number.isFinite(aero.cd0) || aero.cd0 < 0)) {
    errors.push('aircraft.physics.aerodynamics.cd0 must be non-negative');
  }
  if (aero.oswaldEfficiency !== undefined
    && (!Number.isFinite(aero.oswaldEfficiency) || aero.oswaldEfficiency <= 0 || aero.oswaldEfficiency > 1)) {
    errors.push('aircraft.physics.aerodynamics.oswaldEfficiency must be in (0, 1]');
  }
  if (aero.flapAngles !== undefined && (!Array.isArray(aero.flapAngles)
    || aero.flapAngles.length === 0 || !aero.flapAngles.every(Number.isFinite))) {
    errors.push('aircraft.physics.aerodynamics.flapAngles must be a non-empty array of finite numbers');
  }
}

function validatePropulsion(propulsion, errors) {
  if (propulsion === undefined) return;
  if (!propulsion || typeof propulsion !== 'object' || Array.isArray(propulsion)) {
    errors.push('aircraft.physics.propulsion must be an object');
    return;
  }
  if (propulsion.numEngines !== undefined
    && (!Number.isInteger(propulsion.numEngines) || propulsion.numEngines < 1)) {
    errors.push('aircraft.physics.propulsion.numEngines must be a positive integer');
  }
  if (propulsion.maxStaticThrustPerEngineN !== undefined
    && (!Number.isFinite(propulsion.maxStaticThrustPerEngineN) || propulsion.maxStaticThrustPerEngineN <= 0)) {
    errors.push('aircraft.physics.propulsion.maxStaticThrustPerEngineN must be positive');
  }
  if (propulsion.fuelCapacityKg !== undefined
    && (!Number.isFinite(propulsion.fuelCapacityKg) || propulsion.fuelCapacityKg < 0)) {
    errors.push('aircraft.physics.propulsion.fuelCapacityKg must be non-negative');
  }
}

function validateAudio(audio, errors) {
  if (audio === undefined) return;
  if (!audio || typeof audio !== 'object' || Array.isArray(audio)) {
    errors.push('aircraft.physics.audio must be an object');
    return;
  }
  if (audio.engineType !== undefined && !['jet', 'piston'].includes(audio.engineType)) {
    errors.push('aircraft.physics.audio.engineType must be jet or piston');
  }
  for (const field of ['cylinders', 'propellerBlades', 'idleRpm', 'maxRpm']) {
    if (audio[field] !== undefined && (!Number.isFinite(audio[field]) || audio[field] <= 0)) {
      errors.push(`aircraft.physics.audio.${field} must be positive`);
    }
  }
}

function validateLandingGear(gear, errors) {
  if (gear === undefined) return;
  if (!gear || typeof gear !== 'object' || Array.isArray(gear)) {
    errors.push('aircraft.physics.landingGear must be an object');
    return;
  }
  if (gear.cgGroundHeightM !== undefined
    && (!Number.isFinite(gear.cgGroundHeightM) || gear.cgGroundHeightM <= 0)) {
    errors.push('aircraft.physics.landingGear.cgGroundHeightM must be positive');
  }
  if (gear.contacts !== undefined) {
    if (!Array.isArray(gear.contacts) || gear.contacts.length < 3) {
      errors.push('aircraft.physics.landingGear.contacts must contain at least 3 gear struts');
    } else {
      gear.contacts.forEach((contact, index) => {
        const where = `aircraft.physics.landingGear.contacts[${index}]`;
        if (!contact || typeof contact !== 'object') {
          errors.push(`${where} must be an object`);
          return;
        }
        if (typeof contact.id !== 'string' || !contact.id) errors.push(`${where}.id is required`);
        if (!hasFiniteVector3(contact.localPos)) errors.push(`${where}.localPos must have finite x, y and z`);
        for (const field of ['wheelRadius', 'restLength', 'kSpring', 'cDamper']) {
          if (!Number.isFinite(contact[field]) || contact[field] <= 0) {
            errors.push(`${where}.${field} must be positive`);
          }
        }
      });
    }
  }
  if (gear.bodySupportPoints !== undefined) {
    const raw = gear.bodySupportPoints;
    const entries = Array.isArray(raw)
      ? raw.map((item, index) => ({ where: `aircraft.physics.landingGear.bodySupportPoints[${index}]`, item }))
      : (raw && typeof raw === 'object'
        ? Object.entries(raw).map(([key, item]) => ({
          where: `aircraft.physics.landingGear.bodySupportPoints.${key}`,
          item,
        }))
        : null);
    if (!entries || entries.length === 0) {
      errors.push('aircraft.physics.landingGear.bodySupportPoints must be a non-empty array or map');
    } else {
      for (const { where, item } of entries) {
        const position = item?.position ?? item;
        if (!hasFiniteVector3(position)) errors.push(`${where} needs finite 3D coordinates`);
        if (item?.weight !== undefined && (!Number.isFinite(item.weight) || item.weight <= 0)) {
          errors.push(`${where}.weight must be positive`);
        }
        if (item?.id !== undefined && (typeof item.id !== 'string' || !item.id)) {
          errors.push(`${where}.id must be a non-empty string`);
        }
      }
    }
  }
}

function validatePerformanceEnvelope(envelope, errors) {
  if (envelope === undefined) return;
  const where = 'aircraft.physics.specs.performanceEnvelope';
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    errors.push(`${where} must be an object`);
    return;
  }
  if (!Number.isFinite(envelope.cruiseAltitudeM) || envelope.cruiseAltitudeM < 0) {
    errors.push(`${where}.cruiseAltitudeM must be a non-negative number`);
  }
  if (!Number.isFinite(envelope.startTasKnots) || envelope.startTasKnots <= 0) {
    errors.push(`${where}.startTasKnots must be positive`);
  }
  const hasMach = envelope.maxMach !== undefined;
  const hasVne = envelope.vneKnots !== undefined;
  if (!hasMach && !hasVne) {
    errors.push(`${where} requires maxMach or vneKnots`);
  }
  if (hasMach && (!Number.isFinite(envelope.maxMach) || envelope.maxMach <= 0)) {
    errors.push(`${where}.maxMach must be positive`);
  }
  if (hasVne && (!Number.isFinite(envelope.vneKnots) || envelope.vneKnots <= 0)) {
    errors.push(`${where}.vneKnots must be positive`);
  }
  if (envelope.useReheat !== undefined && typeof envelope.useReheat !== 'boolean') {
    errors.push(`${where}.useReheat must be a boolean`);
  }
  if (envelope.durationSec !== undefined
    && (!Number.isFinite(envelope.durationSec) || envelope.durationSec <= 0 || envelope.durationSec > 600)) {
    errors.push(`${where}.durationSec must be in (0, 600]`);
  }
  if (envelope.minSpecFraction !== undefined
    && (!Number.isFinite(envelope.minSpecFraction) || envelope.minSpecFraction <= 0 || envelope.minSpecFraction > 1)) {
    errors.push(`${where}.minSpecFraction must be in (0, 1]`);
  }
  if (envelope.maxSpecFraction !== undefined
    && (!Number.isFinite(envelope.maxSpecFraction) || envelope.maxSpecFraction <= 1)) {
    errors.push(`${where}.maxSpecFraction must be greater than 1`);
  }
}

function validateCockpitConfig(cockpit, errors) {
  if (cockpit === undefined) return;
  const where = 'aircraft.physics.cockpit';
  if (!cockpit || typeof cockpit !== 'object' || Array.isArray(cockpit)) {
    errors.push(`${where} must be an object`);
    return;
  }
  if (cockpit.captainEyePos !== undefined) {
    const eye = cockpit.captainEyePos;
    if (!eye || typeof eye !== 'object' || Array.isArray(eye)
      || !['x', 'y', 'z'].every(axis => Number.isFinite(eye[axis]))) {
      errors.push(`${where}.captainEyePos must have finite x, y, z coordinates`);
    }
  }
  if (cockpit.defaultLookPitchRad !== undefined && !Number.isFinite(cockpit.defaultLookPitchRad)) {
    errors.push(`${where}.defaultLookPitchRad must be finite`);
  }
  for (const field of ['defaultFov', 'exteriorFov', 'chaseDistance', 'chaseHeight', 'droneDistance', 'droneHeight']) {
    if (cockpit[field] !== undefined && (!Number.isFinite(cockpit[field]) || cockpit[field] <= 0)) {
      errors.push(`${where}.${field} must be positive`);
    }
  }
  if (cockpit.hasPhotoCockpit !== undefined && typeof cockpit.hasPhotoCockpit !== 'boolean') {
    errors.push(`${where}.hasPhotoCockpit must be a boolean`);
  }
}

function validateAircraftBinding(aircraft, errors, manifest) {
  if (!aircraft || typeof aircraft !== 'object') {
    errors.push('aircraft declaration is required');
    return;
  }
  const hasExtends = aircraft.extends !== undefined;
  if (hasExtends) {
    if (typeof aircraft.extends !== 'string'
      || (!BUILTIN_AIRCRAFT_IDS.has(aircraft.extends) && !AIRCRAFT_ADDON_ID.test(aircraft.extends))) {
      errors.push('aircraft.extends must be a built-in aircraft ID (B738, F16, C172) or an aircraft addon ID');
    } else if (AIRCRAFT_ADDON_ID.test(aircraft.extends)) {
      if (aircraft.extends === manifest?.id) {
        errors.push('aircraft.extends cannot reference itself');
      } else if (Array.isArray(manifest?.dependencies)
        && !manifest.dependencies.some(dep => dep?.id === aircraft.extends)) {
        errors.push(`aircraft.extends ${aircraft.extends} must be declared in dependencies`);
      }
    }
  }
  if (!IDENTIFIER.test(aircraft.id ?? '') || aircraft.id.length > 24) {
    errors.push('aircraft.id must be a short lowercase identifier');
  }
  if (!hasExtends) {
    if (!aircraft.physics || !['rigid-body-v1', 'flight-model-v1'].includes(aircraft.physics.profile)) {
      errors.push('aircraft.physics.profile must be a supported physics profile');
    }
    for (const field of ['massKg', 'wingAreaM2', 'wingspanM', 'lengthM']) {
      if (!Number.isFinite(aircraft.physics?.[field]) || aircraft.physics[field] <= 0) {
        errors.push(`aircraft.physics.${field} must be positive`);
      }
    }
  } else if (aircraft.physics !== undefined) {
    if (!aircraft.physics || typeof aircraft.physics !== 'object' || Array.isArray(aircraft.physics)) {
      errors.push('aircraft.physics must be an object');
    } else {
      if (aircraft.physics.profile !== undefined
        && !['rigid-body-v1', 'flight-model-v1'].includes(aircraft.physics.profile)) {
        errors.push('aircraft.physics.profile must be a supported physics profile');
      }
      for (const field of ['massKg', 'wingAreaM2', 'wingspanM', 'lengthM']) {
        if (aircraft.physics[field] !== undefined
          && (!Number.isFinite(aircraft.physics[field]) || aircraft.physics[field] <= 0)) {
          errors.push(`aircraft.physics.${field} must be positive`);
        }
      }
    }
  }
  if (aircraft.physics && typeof aircraft.physics === 'object' && !Array.isArray(aircraft.physics)) {
    validateMassProperties(aircraft.physics.massProperties, errors);
    validateAerodynamics(aircraft.physics.aerodynamics, errors);
    validatePropulsion(aircraft.physics.propulsion, errors);
    validateAudio(aircraft.physics.audio, errors);
    validateLandingGear(aircraft.physics.landingGear, errors);
    validateCockpitConfig(aircraft.physics.cockpit, errors);
    validatePerformanceEnvelope(aircraft.physics.specs?.performanceEnvelope, errors);
  }
  if (aircraft.model !== undefined) validResource(aircraft.model, errors, 'aircraft.model');
  else if (!hasExtends) errors.push('aircraft.model is required');
  if (aircraft.model?.yawOffsetDeg !== undefined
    && (!Number.isFinite(aircraft.model.yawOffsetDeg) || Math.abs(aircraft.model.yawOffsetDeg) > 360)) {
    errors.push('aircraft.model.yawOffsetDeg must be finite and within ±360');
  }
  if (aircraft.cockpit !== undefined) validResource(aircraft.cockpit, errors, 'aircraft.cockpit');
  if (aircraft.cockpit?.showExterior !== undefined && typeof aircraft.cockpit.showExterior !== 'boolean') {
    errors.push('aircraft.cockpit.showExterior must be a boolean');
  }
  const bindings = aircraft.controlBindings;
  if (!hasExtends || bindings !== undefined) {
    if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) {
      errors.push('aircraft.controlBindings must map controls to node names');
    } else {
      for (const [control, node] of Object.entries(bindings)) {
        if (!['azimuth', 'elevator', 'rudder', 'flaps', 'gear'].includes(control) || typeof node !== 'string' || !node) {
          errors.push(`invalid control binding for ${control}`);
        }
      }
    }
  }
  if (aircraft.script) errors.push('external scripts are not allowed in v1');
  validateAircraftAnimation(aircraft.animation, errors);
  validateAircraftLivery(aircraft.livery, errors);
}

const TAIL_EMBLEM_KINDS = new Set(['taegeuk']);

function validateAircraftLivery(livery, errors) {
  if (livery === undefined) return;
  if (!livery || typeof livery !== 'object' || Array.isArray(livery)) {
    errors.push('aircraft.livery must be an object');
    return;
  }
  if (livery.script) errors.push('aircraft.livery.script is forbidden');
  if (livery.airline !== undefined && (typeof livery.airline !== 'string' || !livery.airline.trim())) {
    errors.push('aircraft.livery.airline must be a non-empty string');
  }
  if (livery.scheme !== undefined) {
    const scheme = livery.scheme;
    if (!scheme || typeof scheme !== 'object' || Array.isArray(scheme)) {
      errors.push('aircraft.livery.scheme must be an object');
    } else {
      if (!HEX_COLOR.test(scheme.topColor ?? '')) errors.push('aircraft.livery.scheme.topColor must be #rrggbb');
      if (!HEX_COLOR.test(scheme.bellyColor ?? '')) errors.push('aircraft.livery.scheme.bellyColor must be #rrggbb');
      if (scheme.tailColor !== undefined && !HEX_COLOR.test(scheme.tailColor)) {
        errors.push('aircraft.livery.scheme.tailColor must be #rrggbb');
      }
      if (scheme.stripeColor !== undefined && !HEX_COLOR.test(scheme.stripeColor)) {
        errors.push('aircraft.livery.scheme.stripeColor must be #rrggbb');
      }
      if (scheme.splitY !== undefined && !Number.isFinite(scheme.splitY)) {
        errors.push('aircraft.livery.scheme.splitY must be finite');
      }
      if (scheme.stripeHalfHeight !== undefined
        && (!Number.isFinite(scheme.stripeHalfHeight) || scheme.stripeHalfHeight < 0)) {
        errors.push('aircraft.livery.scheme.stripeHalfHeight must be non-negative');
      }
    }
  }
  if (livery.title !== undefined) {
    const title = livery.title;
    if (!title || typeof title !== 'object' || Array.isArray(title)) {
      errors.push('aircraft.livery.title must be an object');
    } else {
      if (typeof title.text !== 'string' || !title.text.trim() || title.text.length > 40) {
        errors.push('aircraft.livery.title.text must be a non-empty string up to 40 characters');
      }
      if (title.color !== undefined && !HEX_COLOR.test(title.color)) {
        errors.push('aircraft.livery.title.color must be #rrggbb');
      }
    }
  }
  if (livery.tailEmblem !== undefined) {
    const emblem = livery.tailEmblem;
    if (!emblem || typeof emblem !== 'object' || Array.isArray(emblem)) {
      errors.push('aircraft.livery.tailEmblem must be an object');
    } else if (emblem.map !== undefined) {
      validResource(emblem.map, errors, 'aircraft.livery.tailEmblem.map');
    } else if (!TAIL_EMBLEM_KINDS.has(emblem.kind)) {
      errors.push('aircraft.livery.tailEmblem needs a supported kind (taegeuk) or map resource');
    } else {
      for (const field of ['primaryColor', 'secondaryColor', 'accentColor']) {
        if (emblem[field] !== undefined && !HEX_COLOR.test(emblem[field])) {
          errors.push(`aircraft.livery.tailEmblem.${field} must be #rrggbb`);
        }
      }
    }
  }
  if (livery.materials !== undefined) {
    if (!livery.materials || typeof livery.materials !== 'object' || Array.isArray(livery.materials)
      || Object.keys(livery.materials).length === 0) {
      errors.push('aircraft.livery.materials must be a non-empty object');
    } else {
      for (const [target, spec] of Object.entries(livery.materials)) {
        const where = `aircraft.livery.materials.${target}`;
        if (!target || !spec || typeof spec !== 'object' || Array.isArray(spec)) {
          errors.push(`${where} must be an object`);
          continue;
        }
        if (spec.color !== undefined && !HEX_COLOR.test(spec.color)) {
          errors.push(`${where}.color must be #rrggbb`);
        }
        if (spec.roughness !== undefined
          && (!Number.isFinite(spec.roughness) || spec.roughness < 0 || spec.roughness > 1)) {
          errors.push(`${where}.roughness must be between 0 and 1`);
        }
        if (spec.metalness !== undefined
          && (!Number.isFinite(spec.metalness) || spec.metalness < 0 || spec.metalness > 1)) {
          errors.push(`${where}.metalness must be between 0 and 1`);
        }
        if (spec.map !== undefined) validResource(spec.map, errors, `${where}.map`);
      }
    }
  }
}

const ANIMATION_CONTROLS = new Set([
  'azimuth', 'elevator', 'rudder', 'flaps', 'gear', 'ailerons',
  'elevatorLeft', 'elevatorRight', 'flapsLeft', 'flapsRight',
  'gearLeft', 'gearRight', 'gearTail', 'aileronLeft', 'aileronRight',
  'gearDoorLeft', 'gearDoorRight', 'gearDoorTail', 'gearWheelLeft', 'gearWheelRight',
]);
const ANIMATION_INPUTS = new Set(['elevator', 'aileron', 'rudder', 'normalized', 'rpm', 'gearState', 'flapsIndex', 'compressions']);

function validateAircraftAnimation(animation, errors) {
  if (animation === undefined) return;
  if (!animation || animation.schema !== 'transform-v1' || !animation.controls
    || typeof animation.controls !== 'object' || Array.isArray(animation.controls)) {
    errors.push('aircraft.animation needs schema transform-v1 and a controls object');
    return;
  }
  if (animation.script) errors.push('aircraft.animation.script is forbidden');
  const nodes = new Set();
  for (const [control, binding] of Object.entries(animation.controls)) {
    const where = `aircraft.animation.controls.${control}`;
    if (!ANIMATION_CONTROLS.has(control)) {
      errors.push(`${where} is unsupported`);
      continue;
    }
    if (!binding || typeof binding !== 'object' || Array.isArray(binding)) {
      errors.push(`${where} must be an object`);
      continue;
    }
    if (typeof binding.node !== 'string' || !binding.node) errors.push(`${where}.node is required`);
    else if (nodes.has(binding.node)) errors.push(`${where}.node duplicates ${binding.node}`);
    else nodes.add(binding.node);
    if (!['x', 'y', 'z'].includes(binding.axis)) errors.push(`${where}.axis must be x, y or z`);
    if (!ANIMATION_INPUTS.has(binding.input)) errors.push(`${where}.input is unsupported`);
    if (!Number.isFinite(binding.neutralDeg ?? 0)) errors.push(`${where}.neutralDeg must be finite`);
    if (binding.invert !== undefined && typeof binding.invert !== 'boolean') {
      errors.push(`${where}.invert must be a boolean`);
    }
    if (binding.rangeDeg !== undefined && (!Array.isArray(binding.rangeDeg)
      || binding.rangeDeg.length !== 2 || !binding.rangeDeg.every(Number.isFinite)
      || binding.rangeDeg[0] >= binding.rangeDeg[1])) {
      errors.push(`${where}.rangeDeg needs a finite [min, max] pair`);
    }
    if (binding.rpmRange !== undefined && (!Array.isArray(binding.rpmRange)
      || binding.rpmRange.length !== 2 || !binding.rpmRange.every(value => Number.isFinite(value) && value >= 0)
      || binding.rpmRange[0] >= binding.rpmRange[1])) {
      errors.push(`${where}.rpmRange needs a finite [min, max] pair`);
    }
    if (binding.smoothingSec !== undefined && (!Number.isFinite(binding.smoothingSec) || binding.smoothingSec < 0)) {
      errors.push(`${where}.smoothingSec must be non-negative`);
    }
    if (binding.pivot !== undefined && (!binding.pivot || typeof binding.pivot !== 'object'
      || !['x', 'y', 'z'].every(axis => Number.isFinite(binding.pivot[axis])))) {
      errors.push(`${where}.pivot needs finite x, y and z`);
    }
  }
}

function validateAircraftWeapons(weapons, errors) {
  if (weapons === undefined) return;
  if (!weapons || typeof weapons !== 'object' || Array.isArray(weapons)) {
    errors.push('aircraft.weapons must be an object');
    return;
  }
  if (weapons.missiles !== undefined && typeof weapons.missiles !== 'boolean') {
    errors.push('aircraft.weapons.missiles must be a boolean');
  }
  if (weapons.rwr !== undefined && typeof weapons.rwr !== 'boolean') {
    errors.push('aircraft.weapons.rwr must be a boolean');
  }
  if (weapons.bomb !== undefined) {
    const bomb = weapons.bomb;
    if (!bomb || typeof bomb !== 'object' || Array.isArray(bomb)) {
      errors.push('aircraft.weapons.bomb must be an object');
    } else {
      if (typeof bomb.id !== 'string' || !IDENTIFIER.test(bomb.id)) errors.push('aircraft.weapons.bomb.id is invalid');
      if (typeof bomb.label !== 'string' || !bomb.label.trim() || bomb.label.length > 64) {
        errors.push('aircraft.weapons.bomb.label must be a non-empty string of at most 64 characters');
      }
      if (!Array.isArray(bomb.mount) || bomb.mount.length !== 3
        || !bomb.mount.every(value => Number.isFinite(value) && Math.abs(value) <= 20)) {
        errors.push('aircraft.weapons.bomb.mount must be a bounded [x, y, z] offset in meters');
      }
      if (bomb.model !== undefined) {
        validResource(bomb.model, errors, 'aircraft.weapons.bomb.model');
        if (Number.isFinite(bomb.model.lengthM) && (bomb.model.lengthM < 0.1 || bomb.model.lengthM > 10)) {
          errors.push('aircraft.weapons.bomb.model.lengthM must be between 0.1 and 10 meters');
        }
      }
    }
  }
  if (weapons.guns !== undefined) {
    if (!Array.isArray(weapons.guns) || weapons.guns.length === 0) {
      errors.push('aircraft.weapons.guns must be a non-empty array');
      return;
    }
    weapons.guns.forEach((gun, index) => {
      const where = `aircraft.weapons.guns[${index}]`;
      if (!gun || typeof gun !== 'object' || Array.isArray(gun)) {
        errors.push(`${where} must be an object`);
        return;
      }
      if (!IDENTIFIER.test(gun.id ?? '')) errors.push(`${where}.id is invalid`);
      for (const field of ['capacity', 'roundsPerSecond', 'muzzleVelocityMps', 'projectileMassKg', 'gravityScale', 'convergenceM']) {
        if (gun[field] !== undefined && (!Number.isFinite(gun[field]) || gun[field] <= 0)) {
          errors.push(`${where}.${field} must be positive`);
        }
      }
      if (gun.targetRadiusM !== undefined && (!Number.isFinite(gun.targetRadiusM) || gun.targetRadiusM <= 0)) {
        errors.push(`${where}.targetRadiusM must be positive`);
      }
      if (gun.damageRangeM !== undefined && (!Number.isFinite(gun.damageRangeM) || gun.damageRangeM < 0)) {
        errors.push(`${where}.damageRangeM must be non-negative`);
      }
      if (gun.integrity !== undefined && (!Number.isFinite(gun.integrity) || gun.integrity <= 0)) {
        errors.push(`${where}.integrity must be positive`);
      }
      if (gun.targetRadiusM !== undefined && gun.damageRangeM !== undefined
        && gun.damageRangeM <= gun.targetRadiusM) {
        errors.push(`${where}.damageRangeM must exceed targetRadiusM`);
      }
      if (gun.caliberMm !== undefined && (!Number.isFinite(gun.caliberMm) || gun.caliberMm <= 0)) {
        errors.push(`${where}.caliberMm must be positive`);
      }
      if (gun.muzzleOffsets !== undefined) {
        if (!Array.isArray(gun.muzzleOffsets) || gun.muzzleOffsets.length === 0
          || !gun.muzzleOffsets.every(offset => Array.isArray(offset) && offset.length === 3 && offset.every(Number.isFinite))) {
          errors.push(`${where}.muzzleOffsets must be a non-empty array of [x, y, z] triples`);
        } else if (gun.convergenceM > 0 && gun.muzzleOffsets.some(port => gun.convergenceM + port[2] <= 0)) {
          errors.push(`${where}.convergenceM must place the zero ahead of every muzzle`);
        }
      }
      if (gun.tracerColor !== undefined && !HEX_COLOR.test(gun.tracerColor)) {
        errors.push(`${where}.tracerColor must be #rrggbb`);
      }
    });
  }
}

export function isFormationPilotProgram(program) {
  return program?.kind === 'formation-pilot' && program.abiVersion === 1
    && typeof program.url === 'string' && program.url.length <= 2048 && /^https:\/\//.test(program.url)
    && typeof program.sha256 === 'string' && SHA256.test(program.sha256)
    && Array.isArray(program.capabilities) && program.capabilities.length === 2
    && program.capabilities.includes('pilot.observation.read')
    && program.capabilities.includes('pilot.controls.propose');
}

function validateScenarioFormations(formations, errors) {
  if (formations === undefined) return;
  if (!Array.isArray(formations)) {
    errors.push('scenario.formations must be an array');
    return;
  }
  formations.forEach((formation, index) => {
    const where = `scenario.formations[${index}]`;
    if (!formation || typeof formation !== 'object' || Array.isArray(formation)) {
      errors.push(`${where} must be an object`);
      return;
    }
    if (!IDENTIFIER.test(formation.id ?? '')) errors.push(`${where}.id is invalid`);
    if (!['friendly', 'hostile'].includes(formation.faction)) {
      errors.push(`${where}.faction must be friendly or hostile`);
    }
    if (typeof formation.aircraftId !== 'string' || !formation.aircraftId.trim()) {
      errors.push(`${where}.aircraftId is required`);
    }
    if (formation.pilotProgram !== undefined && !isFormationPilotProgram(formation.pilotProgram)) {
      errors.push(`${where}.pilotProgram requires a pinned formation pilot with scoped observation and control capabilities`);
    }
    const pilotProfile = formation.pilotProfile;
    const bomber = formation.pilotKind === 'bomber' || formation.task === 'strike';
    if (pilotProfile === undefined && formation.pilotProgram === undefined) {
      errors.push(`${where} requires an inline pilotProfile or pinned pilotProgram`);
    }
    if (pilotProfile !== undefined && !bomber && !isFormationPilotProfile(pilotProfile)) {
      errors.push(`${where}.pilotProfile requires bounded flight, perception, and guidance settings`);
    }
    if (pilotProfile !== undefined && bomber && !isBomberPilotProfile(pilotProfile)) {
      errors.push(`${where}.pilotProfile requires bounded bomber flight and dive settings`);
    }
    if (pilotProfile?.aircraftId !== undefined && pilotProfile.aircraftId !== formation.aircraftId) {
      errors.push(`${where}.pilotProfile.aircraftId must match the formation aircraftId`);
    }
    if (formation.pilotPersonaId !== undefined && (typeof formation.pilotPersonaId !== 'string'
      || !IDENTIFIER.test(formation.pilotPersonaId))) {
      errors.push(`${where}.pilotPersonaId must be a valid identifier`);
    }
    if (formation.pilotKind !== undefined && !['dogfight', 'bomber'].includes(formation.pilotKind)) {
      errors.push(`${where}.pilotKind must be dogfight or bomber`);
    }
    if (formation.task !== undefined && !['cap', 'intercept', 'escort', 'strike'].includes(formation.task)) {
      errors.push(`${where}.task must be cap, intercept, escort or strike`);
    }
    if (formation.strikeTarget !== undefined && !isBomberStrike(formation.strikeTarget)) {
      errors.push(`${where}.strikeTarget must be a bounded vessel, group, or world reference`);
    }
    if (!Number.isInteger(formation.count) || formation.count < 1 || formation.count > 12) {
      errors.push(`${where}.count must be an integer between 1 and 12`);
    }
    if (formation.pattern !== undefined
      && !['finger-four', 'v-formation', 'echelon', 'line-abreast'].includes(formation.pattern)) {
      errors.push(`${where}.pattern is unsupported`);
    }
    if (formation.role !== undefined && !['cap', 'intercept', 'escort'].includes(formation.role)) {
      errors.push(`${where}.role must be cap, intercept or escort`);
    }
    if (!formation.start || typeof formation.start !== 'object'
      || !Number.isFinite(formation.start.latitude)
      || !Number.isFinite(formation.start.longitude)
      || !Number.isFinite(formation.start.altitudeM)
      || !Number.isFinite(formation.start.headingDeg)) {
      errors.push(`${where}.start needs finite latitude, longitude, altitudeM and headingDeg`);
    }
  });
}

function validateVesselDeclaration(vessel, errors) {
  if (!vessel || typeof vessel !== 'object' || Array.isArray(vessel)) {
    errors.push('vessel declaration is required');
    return;
  }
  if (!IDENTIFIER.test(vessel.id ?? '')) errors.push('vessel.id is invalid');
  if (vessel.name !== undefined && (typeof vessel.name !== 'string' || !vessel.name.trim())) {
    errors.push('vessel.name must be a non-empty string');
  }
  for (const field of ['lengthM', 'beamM', 'heightM']) {
    if (!Number.isFinite(vessel[field]) || vessel[field] <= 0) {
      errors.push(`vessel.${field} must be positive`);
    }
  }
  validResource(vessel.model, errors, 'vessel.model');
  if (vessel.antiAir !== undefined) {
    const antiAir = vessel.antiAir;
    if (!antiAir || typeof antiAir !== 'object' || Array.isArray(antiAir)) {
      errors.push('vessel.antiAir must be an object');
    } else {
      const mounts = antiAir.mounts ?? [antiAir];
      if (!Array.isArray(mounts) || mounts.length === 0 || mounts.length > MAX_AA_MOUNTS) {
        errors.push(`vessel.antiAir.mounts must have 1-${MAX_AA_MOUNTS} mounts`);
      } else {
        mounts.forEach((mount, index) => {
          const where = `vessel.antiAir.mounts[${index}]`;
          const offset = mount?.offset ?? [mount?.x, mount?.y, mount?.z];
          if (!Array.isArray(offset) || offset.length !== 3 || !offset.every(value => Number.isFinite(value) && Math.abs(value) <= 5000)) {
            errors.push(`${where} needs a bounded XYZ mount offset`);
          }
          const gun = mount?.gun ?? antiAir.gun ?? {};
          if (!gun || typeof gun !== 'object' || Array.isArray(gun)) errors.push(`${where}.gun must be an object`);
          const barrels = gun.barrels ?? mount?.barrels ?? antiAir.barrels;
          if (barrels !== undefined && (!Number.isSafeInteger(barrels) || barrels < 1 || barrels > 4)) {
            errors.push(`${where}.barrels must be an integer between 1 and 4`);
          }
          if (antiAir.faction !== undefined && !['friendly', 'hostile', 'neutral'].includes(antiAir.faction)) {
            errors.push('vessel.antiAir.faction must be friendly, hostile or neutral');
          }
          const bounds = {
            rangeM: [100, 20000],
            burstIntervalSec: [0.05, 60],
            roundsPerBurst: [1, 32],
            hitChance: [0, 1],
            damagePerHit: [0.0001, 1],
            minimumAltitudeM: [0, 5000],
            maximumAltitudeM: [1, 20000],
            muzzleVelocityMps: [200, 2000],
            roundsPerSecond: [1, 60],
            projectileMassKg: [0.01, 30],
            projectileDiameterM: [0.005, 0.2],
            dragCoefficient: [0, 2],
            gravityScale: [0.1, 3],
            lifeSeconds: [1, 20],
            hitRadiusM: [0.5, 30],
            targetRadiusM: [0, 30],
            reactionSec: [0, 3],
            slewDegPerSec: [5, 360],
            aimErrorDeg: [0, 10],
            acceptanceDeg: [0, 15],
          };
          for (const [field, [min, max]] of Object.entries(bounds)) {
            const value = gun[field] ?? mount?.[field] ?? antiAir[field];
            if (value !== undefined && (!Number.isFinite(value) || value < min || value > max)) {
              errors.push(`${where}.${field} must be in [${min}, ${max}]`);
            }
          }
          if (gun.seed !== undefined && !Number.isSafeInteger(gun.seed)) errors.push(`${where}.gun.seed must be a safe integer`);
          if (Number.isFinite(mount?.minimumAltitudeM ?? antiAir.minimumAltitudeM)
            && Number.isFinite(mount?.maximumAltitudeM ?? antiAir.maximumAltitudeM)
            && (mount?.minimumAltitudeM ?? antiAir.minimumAltitudeM) >= (mount?.maximumAltitudeM ?? antiAir.maximumAltitudeM)) {
            errors.push(`${where} needs minimumAltitudeM < maximumAltitudeM`);
          }
          if (mount?.seed !== undefined && !Number.isSafeInteger(mount.seed)) errors.push(`${where}.seed must be a safe integer`);
        });
      }
    }
  }
  if (vessel.collisionBoxes !== undefined) {
    const boxes = vessel.collisionBoxes;
    if (!Array.isArray(boxes)) {
      errors.push('vessel.collisionBoxes must be an array');
    } else {
      boxes.forEach((box, index) => {
        const { min, max } = box ?? {};
        if (!Array.isArray(min) || !Array.isArray(max) || min.length !== 3 || max.length !== 3
          || !min.every((value, axis) => Number.isFinite(value) && Number.isFinite(max[axis]) && value < max[axis])) {
          errors.push(`vessel.collisionBoxes[${index}] needs finite, ordered min and max XYZ corners`);
        }
      });
    }
  }
  if (vessel.flightDeck !== undefined) {
    const deck = vessel.flightDeck;
    if (!deck || typeof deck !== 'object' || Array.isArray(deck)) {
      errors.push('vessel.flightDeck must be an object');
      return;
    }
    for (const field of ['heightM', 'lengthM', 'widthM']) {
      if (!Number.isFinite(deck[field]) || deck[field] <= 0) {
        errors.push(`vessel.flightDeck.${field} must be positive`);
      }
    }
    if (deck.arrestorZone !== undefined) {
      const z = deck.arrestorZone;
      if (!z || typeof z !== 'object' || !Number.isFinite(z.minZ) || !Number.isFinite(z.maxZ) || z.minZ >= z.maxZ) {
        errors.push('vessel.flightDeck.arrestorZone needs finite minZ < maxZ');
      }
    }
    if (deck.launchSlots !== undefined) {
      if (!Array.isArray(deck.launchSlots) || deck.launchSlots.length === 0) {
        errors.push('vessel.flightDeck.launchSlots must be a non-empty array');
      } else {
        deck.launchSlots.forEach((slot, index) => {
          const where = `vessel.flightDeck.launchSlots[${index}]`;
          if (!slot || typeof slot !== 'object' || Array.isArray(slot)) {
            errors.push(`${where} must be an object`);
            return;
          }
          if (!IDENTIFIER.test(slot.id ?? '')) errors.push(`${where}.id is invalid`);
          if (!Number.isFinite(slot.x) || !Number.isFinite(slot.z)) {
            errors.push(`${where} needs finite x and z`);
          }
          if (slot.headingOffsetDeg !== undefined && !Number.isFinite(slot.headingOffsetDeg)) {
            errors.push(`${where}.headingOffsetDeg must be finite`);
          }
        });
      }
    }
  }
}

export const FLIGHT_UI_PREFERRED_POSITIONS = Object.freeze([
  'top-center', 'top-left', 'top-right', 'bottom-center',
]);
const FLIGHT_UI_PANEL_KEYS = new Set([
  'id', 'title', 'text', 'essential', 'priority', 'minWidth', 'preferredPosition', 'overlap',
  'foldable', 'foldedDefault', 'replaceDefaultUi', 'actions',
]);

function validateScenarioFlightUi(panels, errors) {
  if (!Array.isArray(panels) || panels.length > 12) {
    errors.push('scenario.flightUi must be an array of at most 12 panels');
    return;
  }
  const ids = new Set();
  panels.forEach((panel, index) => {
    const where = `scenario.flightUi[${index}]`;
    if (!panel || typeof panel !== 'object' || Array.isArray(panel)) {
      errors.push(`${where} must be a panel object`);
      return;
    }
    for (const key of Object.keys(panel)) {
      if (!FLIGHT_UI_PANEL_KEYS.has(key)) {
        errors.push(`${where}.${key} is not an allowed panel field`);
      }
    }
    if (typeof panel.id !== 'string' || !IDENTIFIER.test(panel.id) || ids.has(panel.id)) {
      errors.push(`${where}.id must be a unique panel identifier`);
    }
    ids.add(panel.id);
    for (const [field, maxLength] of [['title', 100], ['text', 2000]]) {
      if (!isLocalizedTextValue(panel[field], maxLength)) {
        errors.push(`${where}.${field} must be non-empty text of at most ${maxLength} characters`);
      }
    }
    if (panel.essential !== undefined && typeof panel.essential !== 'boolean') {
      errors.push(`${where}.essential must be a boolean`);
    }
    if (panel.priority !== undefined && !Number.isSafeInteger(panel.priority)) {
      errors.push(`${where}.priority must be an integer`);
    }
    if (panel.preferredPosition !== undefined
      && !FLIGHT_UI_PREFERRED_POSITIONS.includes(panel.preferredPosition)) {
      errors.push(`${where}.preferredPosition must be one of ${FLIGHT_UI_PREFERRED_POSITIONS.join(', ')}`);
    }
    if (panel.preferredPosition === 'bottom-center' && panel.overlap !== true) {
      errors.push(`${where}.preferredPosition bottom-center requires overlap: true`);
    }
    if (panel.overlap !== undefined && typeof panel.overlap !== 'boolean') {
      errors.push(`${where}.overlap must be a boolean`);
    }
    if (panel.minWidth !== undefined
      && (!Number.isInteger(panel.minWidth) || panel.minWidth < 160 || panel.minWidth > 480)) {
      errors.push(`${where}.minWidth must be an integer between 160 and 480`);
    }
    for (const boolField of ['foldable', 'foldedDefault', 'replaceDefaultUi']) {
      if (panel[boolField] !== undefined && typeof panel[boolField] !== 'boolean') {
        errors.push(`${where}.${boolField} must be a boolean`);
      }
    }
    if (panel.actions !== undefined) {
      if (!Array.isArray(panel.actions) || panel.actions.length > MAX_PANEL_ACTIONS) {
        errors.push(`${where}.actions must be an array of at most ${MAX_PANEL_ACTIONS} items`);
      } else {
        const actionIds = new Set();
        panel.actions.forEach((action, actionIndex) => {
          const actionWhere = `${where}.actions[${actionIndex}]`;
          validateFlightUiActionDescriptor(action, errors, actionWhere, {
            requireCapability: true,
            allowLocalized: true,
          });
          if (typeof action?.id === 'string') {
            if (actionIds.has(action.id)) errors.push(`${actionWhere}.id must be unique`);
            actionIds.add(action.id);
          }
        });
      }
    }
  });
}

function validateScenarioDeclaration(scenario, errors) {
  if (!scenario || typeof scenario !== 'object') {
    errors.push('scenario declaration is required');
    return;
  }
  if (!IDENTIFIER.test(scenario.id ?? '')) errors.push('scenario.id is invalid');
  if (scenario.flightUi !== undefined) validateScenarioFlightUi(scenario.flightUi, errors);
  if (scenario.title !== undefined && (typeof scenario.title !== 'string' || !scenario.title.trim())) {
    errors.push('scenario.title must be a non-empty string');
  }
  if (scenario.timeOfDay !== undefined
    && (!Number.isFinite(scenario.timeOfDay) || scenario.timeOfDay < 0 || scenario.timeOfDay >= 24)) {
    errors.push('scenario.timeOfDay must be a finite hour in [0, 24)');
  }
  if (scenario.briefing !== undefined && (typeof scenario.briefing !== 'string' || !scenario.briefing.trim())) {
    errors.push('scenario.briefing must be a non-empty string');
  }
  if (scenario.description !== undefined && (typeof scenario.description !== 'string' || !scenario.description.trim())) {
    errors.push('scenario.description must be a non-empty string');
  }
  if (scenario.spectator !== undefined && typeof scenario.spectator !== 'boolean') {
    errors.push('scenario.spectator must be a boolean');
  }
  if (scenario.spectator === true) {
    const formations = Array.isArray(scenario.formations) ? scenario.formations : [];
    if (!['friendly', 'hostile'].every(faction => formations.some(formation => formation?.faction === faction))
      || formations.some(formation => !(formation?.pilotProfile
        || isFormationPilotProgram(formation?.pilotProgram)) || formation.respawn)
      || new Set(formations.map(formation => formation?.id)).size !== formations.length) {
      errors.push('scenario.spectator needs distinct persona formations on both factions with respawn disabled');
    }
  }
  if (scenario.spectatorViews !== undefined) {
    const views = scenario.spectatorViews;
    if (!scenario.spectator || !Array.isArray(views) || views.length < 1 || views.length > 8) {
      errors.push('scenario.spectatorViews requires spectator mode and 1–8 views');
    } else {
      views.forEach((view, index) => {
        const where = `scenario.spectatorViews[${index}]`;
        if (typeof view?.label !== 'string' || !view.label.trim() || view.label.length > 80) {
          errors.push(`${where}.label must contain 1–80 characters`);
        }
        if (view?.kind === 'script-entity') {
          const script = Array.isArray(scenario.scripts)
            && scenario.scripts.find(item => item?.id === view.scriptId);
          if (typeof view.entityId !== 'string' || view.entityId.length > 64 || !IDENTIFIER.test(view.entityId)
            || !Array.isArray(script?.capabilities) || !script.capabilities.includes('entities.spawn')) {
            errors.push(`${where} must name an entity from a scenario script with entities.spawn`);
          }
        } else if (view?.kind === 'vessel') {
          const vessel = Array.isArray(scenario.vessels)
            && scenario.vessels.some(item => item?.id === view.vesselId);
          if (!vessel || !Array.isArray(view.offset) || view.offset.length !== 3
            || !view.offset.every(value => Number.isFinite(value) && Math.abs(value) <= 500)
            || !Number.isFinite(view.pitchDeg ?? 0) || Math.abs(view.pitchDeg ?? 0) > 45) {
            errors.push(`${where} must name a scenario vessel and a bounded local offset and pitch`);
          }
        } else {
          errors.push(`${where}.kind must be script-entity or vessel`);
        }
      });
    }
  }
  if (!['preset', 'tour', 'challenge'].includes(scenario.kind)) {
    errors.push('scenario.kind must be preset, tour or challenge');
  }
  if (!scenario.start || typeof scenario.start !== 'object') {
    errors.push('scenario.start is required');
  } else {
    const frame = scenario.start.frame;
    if (!['wgs84', 'airport-local'].includes(frame)) errors.push('scenario.start.frame must be wgs84 or airport-local');
    if (!Number.isFinite(scenario.start.latitude) || !Number.isFinite(scenario.start.longitude)) {
      errors.push('scenario.start needs finite latitude and longitude');
    }
    for (const field of ['altitudeM', 'headingDeg']) {
      if (!Number.isFinite(scenario.start[field])) errors.push(`scenario.start.${field} must be finite`);
    }
    if (scenario.start.speedKnots !== undefined
      && (!Number.isFinite(scenario.start.speedKnots) || scenario.start.speedKnots <= 0)) {
      errors.push('scenario.start.speedKnots must be positive');
    }
  }
  if (scenario.pilotProfile !== undefined) {
    const profile = scenario.pilotProfile;
    const where = 'scenario.pilotProfile';
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)
      || !IDENTIFIER.test(profile.id ?? '') || !IDENTIFIER.test(profile.missionId ?? '')) {
      errors.push(`${where} needs an id and missionId`);
    }
    for (const key of ['rampRangeM', 'aimPastRampM', 'glideslopeDeg', 'maxBankDeg', 'centerlineGain',
      'centerRateGain', 'headingGain', 'rolloutBrake', 'throttleBase']) {
      if (profile?.carrierPilot?.[key] !== undefined
        && (!Number.isFinite(profile.carrierPilot[key]) || profile.carrierPilot[key] < 0)) {
        errors.push(`${where}.carrierPilot.${key} must be a non-negative number`);
      }
    }
    if (profile?.carrierPilot?.rampSinkFpm !== undefined
      && !Number.isFinite(profile.carrierPilot.rampSinkFpm)) {
      errors.push(`${where}.carrierPilot.rampSinkFpm must be finite`);
    }
    if (profile?.recommendedSpeeds?.approachKnots !== undefined
      && (!Number.isFinite(profile.recommendedSpeeds.approachKnots)
        || profile.recommendedSpeeds.approachKnots <= 0)) {
      errors.push(`${where}.recommendedSpeeds.approachKnots must be positive`);
    }
  }
  const objectives = Array.isArray(scenario.objectives) ? scenario.objectives : [];
  if (scenario.pilotProgram !== undefined) {
    const program = scenario.pilotProgram;
    if (scenario.recovery !== 'carrier-landing-v1'
      || program?.kind !== 'carrier-recovery-pilot' || program.abiVersion !== 1
      || typeof program.url !== 'string' || !/^https:\/\//.test(program.url)
      || typeof program.sha256 !== 'string' || !SHA256.test(program.sha256)
      || !Array.isArray(program.capabilities) || program.capabilities.length !== 2
      || !program.capabilities.includes('pilot.observation.read')
      || !program.capabilities.includes('pilot.controls.propose')) {
      errors.push('scenario.pilotProgram requires a pinned carrier recovery pilot with scoped observation and control capabilities');
    }
  }
  if (scenario.behavior !== undefined) {
    const behavior = scenario.behavior;
    const capabilities = behavior?.capabilities;
    const required = typeof behavior?.kind === 'string' ? CARRIER_BEHAVIOR_CAPABILITIES[behavior.kind] : null;
    if (scenario.recovery !== 'carrier-landing-v1'
      || behavior?.abiVersion !== 1 || !Array.isArray(required)
      || typeof behavior?.url !== 'string' || !/^https:\/\//.test(behavior.url)
      || typeof behavior?.sha256 !== 'string' || !SHA256.test(behavior.sha256)
      || !IDENTIFIER.test(behavior?.vesselId ?? '')
      || !objectives.some(item => item?.type === 'land-on-vessel' && item.vesselId === behavior.vesselId)
      || !Array.isArray(capabilities) || capabilities.length !== required.length
      || !required.every(capability => capabilities.includes(capability))) {
      errors.push('scenario.behavior requires a pinned carrier behavior v1 with its scoped capabilities and recovery vessel');
    }
  }
  if (scenario.effects !== undefined) {
    const effects = scenario.effects;
    const required = typeof effects?.kind === 'string' ? CARRIER_BEHAVIOR_CAPABILITIES[effects.kind] : null;
    if (scenario.recovery !== 'carrier-landing-v1'
      || effects?.abiVersion !== 1 || !Array.isArray(required)
      || typeof effects?.url !== 'string' || !/^https:\/\//.test(effects.url)
      || typeof effects?.sha256 !== 'string' || !SHA256.test(effects.sha256)
      || !IDENTIFIER.test(effects?.vesselId ?? '')
      || !objectives.some(item => item?.type === 'land-on-vessel' && item.vesselId === effects.vesselId)
      || !Array.isArray(effects.capabilities) || effects.capabilities.length !== required.length
      || !required.every(capability => effects.capabilities.includes(capability))) {
      errors.push('scenario.effects requires a pinned carrier effects v1 with its scoped capabilities and recovery vessel');
    }
  }
  if (scenario.uiController !== undefined) {
    const uiController = scenario.uiController;
    if (!uiController || typeof uiController !== 'object' || Array.isArray(uiController)
      || uiController.abiVersion !== FLIGHT_UI_CONTROLLER_ABI_VERSION
      || uiController.kind !== FLIGHT_UI_CONTROLLER_KIND
      || typeof uiController.url !== 'string'
      || !/^https:\/\//.test(uiController.url)
      || typeof uiController.sha256 !== 'string' || !SHA256.test(uiController.sha256)
      || (uiController.replaceDefaultUi !== undefined && typeof uiController.replaceDefaultUi !== 'boolean')
      || !validateFlightUiCapabilities(uiController.capabilities)) {
      errors.push('scenario.uiController requires a pinned scenario-flight-ui v1 controller with valid url, sha256, and scoped capabilities');
    }
  }
  if (scenario.scripts !== undefined) errors.push(...validateScenarioScripts(scenario.scripts));
  if (scenario.recovery !== undefined) {
    if (scenario.recovery !== 'carrier-landing-v1'
      || scenario.pilotProfile?.missionId !== scenario.recovery
      || scenario.missionAdapter !== undefined
      || objectives.filter(objective => objective?.type === 'land-on-vessel').length !== 1) {
      errors.push('scenario.recovery requires carrier-landing-v1, a matching pilot profile, one vessel landing objective, and no missionAdapter');
    }
  }
  if (scenario.missionAdapter !== undefined) {
    const adapter = scenario.missionAdapter;
    const where = 'scenario.missionAdapter';
    if (!adapter || typeof adapter !== 'object' || Array.isArray(adapter)
      || !IDENTIFIER.test(adapter.missionId ?? '')) {
      errors.push(`${where} needs an object with a missionId`);
    }
    if (typeof adapter?.url !== 'string' || (!/^https:\/\//.test(adapter.url) && !isLoopbackAddonUrl(adapter.url))) {
      errors.push(`${where}.url must be an https URL`);
    }
    const adapterShaOptional = isChecksumOptionalUrl(adapter?.url);
    if (adapter?.sha256 !== undefined
      ? (typeof adapter.sha256 !== 'string' || !SHA256.test(adapter.sha256))
      : !adapterShaOptional) {
      errors.push(`${where}.sha256 must be a sha256 hex digest`);
    }
    if (adapter?.export !== undefined && !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(adapter.export)) {
      errors.push(`${where}.export is invalid`);
    }
  }
  if (!Array.isArray(scenario.objectives) || scenario.objectives.length === 0) {
    errors.push('scenario needs at least one objective');
  } else {
    const validObjectiveTypes = [
      'reach-waypoint',
      'maintain-altitude-band',
      'land-at',
      'land-on-vessel',
      'photograph-landmark',
      'destroy-group',
      'defend-vessel',
      'survive',
    ];
    scenario.objectives.forEach((objective, index) => {
      const where = `scenario.objectives[${index}]`;
      if (!objective || !validObjectiveTypes.includes(objective.type)) {
        errors.push(`${where}.type is unsupported in v1`);
        return;
      }
      if (!objective.id || typeof objective.id !== 'string') errors.push(`${where}.id is required`);
      if (objective.type === 'defend-vessel') {
        const group = (id, faction) => Array.isArray(scenario.formations)
          && scenario.formations.some(f => f?.id === id && f.faction === faction);
        if (!Array.isArray(scenario.vessels) || !scenario.vessels.some(v => v?.id === objective.vesselId)
          || !group(objective.defenderGroupId, 'friendly') || !group(objective.escortGroupId, 'hostile')
          || !['airborne', 'staged'].includes(objective.launchMode)
          || (objective.approachTurns !== undefined && (!Number.isInteger(objective.approachTurns)
            || objective.approachTurns < 1 || objective.approachTurns > 60))
          || !Number.isInteger(objective.attackers) || objective.attackers < 1 || objective.attackers > 8
          || !Number.isInteger(objective.integrity) || objective.integrity < 1 || objective.integrity > 8
          || !Number.isInteger(objective.seed) || objective.seed < 0 || objective.seed > 0xffffffff
          || scenario.objectives.length !== 1) errors.push(where + ' requires one bounded raid and declared vessel and groups');
      }
      if (objective.type === 'reach-waypoint' && (!validBounds(objective.bounds ?? null)
        || !Number.isFinite(objective.altitudeM))) {
        errors.push(`${where} needs bounds and a finite altitudeM`);
      }
      if (objective.type === 'land-at' && !IDENTIFIER.test(objective.airportId ?? '')) {
        errors.push(`${where}.airportId is invalid`);
      }
      if (objective.type === 'land-on-vessel') {
        if (typeof objective.vesselId !== 'string' || !IDENTIFIER.test(objective.vesselId)) errors.push(`${where}.vesselId is invalid`);
        const trap = objective.carrierTrap ?? {};
        if (trap && typeof trap === 'object' && !Array.isArray(trap)) {
          for (const key of ['maximumSinkRateMps', 'maximumHeadingErrorDeg', 'maximumRollDeg',
            'maximumLateralOffsetM', 'maximumTouchdownSpeedMps', 'wireEngageSpeedMps',
            'stopSpeedMps', 'stopTicks', 'maximumBounceTicks', 'maximumBolterDistanceM']) {
            if (trap[key] !== undefined && (!Number.isFinite(trap[key]) || trap[key] < 0)) {
              errors.push(`${where}.carrierTrap.${key} must be a non-negative number`);
            }
          }
        }
      }
      if (objective.type === 'photograph-landmark' && !IDENTIFIER.test(objective.landmarkId ?? '')) {
        errors.push(`${where}.landmarkId is invalid`);
      }
      if (objective.type === 'destroy-group' && objective.groupId !== undefined && !IDENTIFIER.test(objective.groupId)) {
        errors.push(`${where}.groupId is invalid`);
      }
      if (objective.type === 'survive' && objective.durationSec !== undefined
        && (!Number.isFinite(objective.durationSec) || objective.durationSec <= 0)) {
        errors.push(`${where}.durationSec must be positive`);
      }
    });
  }
  if (!Array.isArray(scenario.events)) {
    errors.push('scenario.events must be an array');
  } else {
    scenario.events.forEach((event, index) => {
      const where = `scenario.events[${index}]`;
      if (!event || typeof event !== 'object') {
        errors.push(`${where} must be an object`);
        return;
      }
      if (!['on-objective-complete', 'on-touchdown', 'on-time-elapsed'].includes(event.trigger)) {
        errors.push(`${where}.trigger is unsupported in v1`);
      }
      if (!['set-briefing', 'advance-objective', 'complete-scenario', 'fail-scenario'].includes(event.action)) {
        errors.push(`${where}.action is unsupported in v1`);
      }
      if (event.script) errors.push(`${where}.script is forbidden in v1`);
    });
  }
  if (!Array.isArray(scenario.requiredAddons)) errors.push('scenario.requiredAddons must be an array');
  else {
    for (const requirement of scenario.requiredAddons) {
      if (!requirement || !ADDON_ID.test(requirement.id ?? '') || !VERSION.test(requirement.version ?? '')) {
        errors.push('scenario.requiredAddons entries need a valid id and exact version');
      }
    }
  }
}

function validResource(resource, errors, label) {
  if (!resource || typeof resource !== 'object' || typeof resource.url !== 'string' || !resource.url) {
    errors.push(`${label} needs a url and sha256 hex digest`);
    return;
  }
  if (resource.sha256 === undefined || resource.sha256 === null) {
    if (!isChecksumOptionalUrl(resource.url)) {
      errors.push(`${label} needs a url and sha256 hex digest`);
    }
    return;
  }
  if (typeof resource.sha256 !== 'string' || !SHA256.test(resource.sha256)) {
    errors.push(`${label} needs a url and sha256 hex digest`);
  }
}

export function validateAddonManifest(manifest, { addonApiVersion, coreVersion } = {}) {
  const effectiveApiVersion = addonApiVersion ?? coreVersion;
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, errors: ['manifest must be an object'] };
  }
  if (manifest.schemaVersion !== ADDON_SCHEMA_VERSION) errors.push('unsupported schemaVersion');
  const match = typeof manifest.id === 'string' ? ADDON_ID.exec(manifest.id) : null;
  if (!match) errors.push('id must be <publisher>/<type>/<name>');
  const [, publisher, type, name] = match ?? [];
  if (match && !ADDON_TYPES.has(type)) errors.push('unsupported addon type');
  if (typeof manifest.version !== 'string' || !VERSION.test(manifest.version)) errors.push('invalid version');
  if (manifest.publisher !== publisher) errors.push('publisher must match the id namespace');
  if (typeof manifest.license !== 'string' || !manifest.license) errors.push('license is required');
  if (typeof manifest.attribution !== 'string' || !manifest.attribution) errors.push('attribution is required');
  if (!manifest.addonApiRange || typeof manifest.addonApiRange !== 'object'
    || typeof manifest.addonApiRange.min !== 'string' || typeof manifest.addonApiRange.maxExclusive !== 'string') {
    errors.push('addonApiRange needs min and maxExclusive');
  } else {
    let rangeValid = true;
    try {
      if (compareVersions(manifest.addonApiRange.min, manifest.addonApiRange.maxExclusive) >= 0) rangeValid = false;
    } catch {
      rangeValid = false;
    }
    if (!rangeValid) errors.push('addonApiRange must be a valid min < maxExclusive interval');
    if (effectiveApiVersion !== undefined && !addonApiVersionInRange(effectiveApiVersion, manifest.addonApiRange)) {
      errors.push(`addon API version ${effectiveApiVersion} is outside the declared range`);
    }
  }
  if (!Array.isArray(manifest.dependencies)) errors.push('dependencies must be an array');
  else {
    const ids = new Set();
    for (const dependency of manifest.dependencies) {
      if (!dependency || typeof dependency.id !== 'string' || !ADDON_ID.test(dependency.id)
        || typeof dependency.version !== 'string' || !VERSION.test(dependency.version)) {
        errors.push('each dependency needs an id and an exact version');
      } else if (dependency.id === manifest.id) {
        errors.push('an addon cannot depend on itself');
      } else if (ids.has(dependency.id)) {
        errors.push(`duplicate dependency ${dependency.id}`);
      } else {
        ids.add(dependency.id);
      }
    }
  }

  if (type === 'region') {
    if (!validBounds(manifest.region?.bounds)) errors.push('region bounds are invalid');
    if (!Number.isFinite(manifest.region?.origin?.latitude) || !Number.isFinite(manifest.region?.origin?.longitude)) {
      errors.push('region origin needs WGS84 latitude and longitude');
    }
    if (typeof manifest.region?.verticalDatum !== 'string' || !manifest.region.verticalDatum) {
      errors.push('region verticalDatum is required');
    }
    const tiles = manifest.region?.tiles;
    if (tiles !== undefined) {
      if (!tiles || typeof tiles !== 'object' || !['pmtiles', 'xyz-image', 'terrain-rgb'].includes(tiles.format)
        || !Number.isInteger(tiles.minZoom) || !Number.isInteger(tiles.maxZoom)
        || tiles.minZoom < 0 || tiles.maxZoom < tiles.minZoom || tiles.maxZoom > 22) {
        errors.push('region tiles need a supported format and a valid zoom range');
      } else if (tiles.format === 'pmtiles') {
        validResource({ url: tiles.url, sha256: tiles.sha256 ?? tiles.checksum }, errors, 'region tiles');
      } else if (tiles.template !== undefined) {
        if (typeof tiles.template !== 'string' || !tiles.template) {
          errors.push('region tiles template must be a non-empty URL template');
        }
        if (typeof tiles.immutableRevision !== 'string' || !tiles.immutableRevision.trim()) {
          errors.push('region tiled collections require an immutableRevision');
        }
        if (tiles.indexSha256 !== undefined && (typeof tiles.indexSha256 !== 'string' || !SHA256.test(tiles.indexSha256))) {
          errors.push('region tiles indexSha256 must be a sha256 hex digest');
        }
      } else {
        validResource({ url: tiles.url, sha256: tiles.checksum }, errors, 'region tiles');
      }
    }
  }
  if (type === 'region') {
    validateBuildingOverrides(manifest.region?.buildingOverrides, errors, 'region.buildingOverrides');
    validateRegionPalette(manifest.region?.palette, errors);
    validateRegionBookmarks(manifest.region?.bookmarks, errors);
  }
  if (type === 'aircraft') {
    validateAircraftBinding(manifest.aircraft, errors, manifest);
    validateAircraftWeapons(manifest.aircraft?.weapons, errors);
    const { damageMultiplier, fuelFireChance } = manifest.aircraft ?? {};
    if (damageMultiplier !== undefined && (!Number.isFinite(damageMultiplier) || damageMultiplier <= 0)) {
      errors.push('aircraft.damageMultiplier must be positive');
    }
    if (fuelFireChance !== undefined && (!Number.isFinite(fuelFireChance) || fuelFireChance < 0 || fuelFireChance > 1)) {
      errors.push('aircraft.fuelFireChance must be between 0 and 1');
    }
    if (manifest.aircraft?.extends !== undefined) {
      if (manifest.assets !== undefined) validAssetSet(manifest.assets, errors, 'assets');
    } else {
      validAssetSet(manifest.assets, errors, 'assets');
    }
  }
  if (type === 'scenario') {
    validateScenarioDeclaration(manifest.scenario, errors);
    validateScenarioFormations(manifest.scenario?.formations, errors);
    if (manifest.scenario?.soundAssets !== undefined) {
      const assets = manifest.scenario.soundAssets;
      if (!Array.isArray(assets) || assets.length === 0 || assets.length > 8) {
        errors.push('scenario.soundAssets must contain 1-8 entries');
      } else {
        const names = new Set();
        assets.forEach((asset, index) => {
          const where = `scenario.soundAssets[${index}]`;
          if (typeof asset?.id !== 'string' || !IDENTIFIER.test(asset.id) || names.has(asset.id)) {
            errors.push(`${where}.id must be a unique identifier`);
          }
          names.add(asset.id);
          validResource(asset, errors, where);
        });
      }
    }
    if (manifest.assets !== undefined) validAssetSet(manifest.assets, errors, 'assets');
  }
  if (type === 'vessel') {
    validateVesselDeclaration(manifest.vessel, errors);
    if (manifest.assets !== undefined) validAssetSet(manifest.assets, errors, 'assets');
  }
  return { ok: errors.length === 0, errors, id: manifest.id, version: manifest.version, type };
}

function hasForbiddenScriptKey(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 16) return false;
  if (Array.isArray(value)) return value.some(item => hasForbiddenScriptKey(item, depth + 1));
  for (const [key, item] of Object.entries(value)) {
    if (key === 'script') return true;
    if (hasForbiddenScriptKey(item, depth + 1)) return true;
  }
  return false;
}

function validatePackAddonRef(value, expectedType, catalogIds, errors, fieldName) {
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(`${fieldName} is required`);
    return false;
  }
  const match = ADDON_ID.exec(value);
  if (!match) {
    errors.push(`${fieldName} must be a full catalog ID (<publisher>/<type>/<name>)`);
    return false;
  }
  const [, , actualType] = match;
  if (actualType !== expectedType) {
    errors.push(`${fieldName} must reference a ${expectedType} addon (got ${actualType})`);
    return false;
  }
  if (!catalogIds.has(value)) {
    errors.push(`${fieldName} references unknown catalog addon "${value}"`);
    return false;
  }
  return true;
}

function validateCatalogPack(pack, catalogIds, errors) {
  if (pack === undefined) return;
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) {
    errors.push('pack must be an object');
    return;
  }
  if (hasForbiddenScriptKey(pack)) {
    errors.push('pack must not contain script fields');
  }
  if (typeof pack.id !== 'string' || !IDENTIFIER.test(pack.id)) {
    errors.push('pack.id must be a valid identifier');
  }
  if (pack.alias !== undefined && (typeof pack.alias !== 'string' || !IDENTIFIER.test(pack.alias))) {
    errors.push('pack.alias must be a valid identifier');
  }
  if (typeof pack.title !== 'string' || !pack.title.trim()) {
    errors.push('pack.title must be a non-empty string');
  }
  if (pack.subtitle !== undefined && (typeof pack.subtitle !== 'string' || !pack.subtitle.trim())) {
    errors.push('pack.subtitle must be a non-empty string');
  }
  if (pack.description !== undefined && (typeof pack.description !== 'string' || !pack.description.trim())) {
    errors.push('pack.description must be a non-empty string');
  }
  if (pack.pickerNotice !== undefined
    && (typeof pack.pickerNotice !== 'string' || !pack.pickerNotice.trim() || pack.pickerNotice.length > 300)) {
    errors.push('pack.pickerNotice must be a non-empty string of at most 300 characters');
  }
  if (typeof pack.mode !== 'string' || !SUPPORTED_PACK_MODES.includes(pack.mode)) {
    errors.push(`pack.mode "${pack.mode ?? ''}" is unsupported`);
    return;
  }
  if (pack.timeOfDay !== undefined
    && (!Number.isFinite(pack.timeOfDay) || pack.timeOfDay < 0 || pack.timeOfDay >= 24)) {
    errors.push('pack.timeOfDay must be a finite hour in [0, 24)');
  }
  if (pack.mode !== 'exclusive') return;

  const lobby = pack.lobby;
  if (!lobby || typeof lobby !== 'object' || Array.isArray(lobby)) {
    errors.push('pack.lobby is required for exclusive packs');
  } else {
    if (typeof lobby.layout !== 'string' || !SUPPORTED_LOBBY_LAYOUTS.includes(lobby.layout)) {
      errors.push(`pack.lobby.layout "${lobby.layout ?? ''}" is unsupported`);
    }
    if (lobby.theme !== undefined && (typeof lobby.theme !== 'string' || !IDENTIFIER.test(lobby.theme))) {
      errors.push('pack.lobby.theme must be a valid identifier');
    }
    if (lobby.hideBuiltin !== undefined && typeof lobby.hideBuiltin !== 'boolean') {
      errors.push('pack.lobby.hideBuiltin must be a boolean');
    }
    validatePackAddonRef(lobby.defaultScenarioId, 'scenario', catalogIds, errors, 'pack.lobby.defaultScenarioId');
    const defaultAircraftOk = validatePackAddonRef(
      lobby.defaultAircraftId,
      'aircraft',
      catalogIds,
      errors,
      'pack.lobby.defaultAircraftId',
    );
    validatePackAddonRef(lobby.backdropRegionId, 'region', catalogIds, errors, 'pack.lobby.backdropRegionId');
    if (lobby.playableAircraftIds !== undefined) {
      if (!Array.isArray(lobby.playableAircraftIds) || lobby.playableAircraftIds.length === 0) {
        errors.push('pack.lobby.playableAircraftIds must be a non-empty array');
      } else {
        const seenPlayable = new Set();
        lobby.playableAircraftIds.forEach((aircraftId, index) => {
          const field = `pack.lobby.playableAircraftIds[${index}]`;
          if (seenPlayable.has(aircraftId)) {
            errors.push(`${field} duplicates "${aircraftId}"`);
            return;
          }
          seenPlayable.add(aircraftId);
          validatePackAddonRef(aircraftId, 'aircraft', catalogIds, errors, field);
        });
        if (defaultAircraftOk && !seenPlayable.has(lobby.defaultAircraftId)) {
          errors.push('pack.lobby.playableAircraftIds must include pack.lobby.defaultAircraftId');
        }
      }
    }
  }

  const hud = pack.hud;
  if (!hud || typeof hud !== 'object' || Array.isArray(hud)) {
    errors.push('pack.hud is required for exclusive packs');
  } else {
    if (typeof hud.preset !== 'string' || !SUPPORTED_HUD_PRESETS.includes(hud.preset)) {
      errors.push(`pack.hud.preset "${hud.preset ?? ''}" is unsupported`);
    }
    if (hud.gunsight !== undefined
      && (typeof hud.gunsight !== 'string' || !SUPPORTED_GUNSIGHTS.includes(hud.gunsight))) {
      errors.push(`pack.hud.gunsight "${hud.gunsight ?? ''}" is unsupported`);
    }
    if (hud.flightOverlay !== undefined && !['flight', 'reflector'].includes(hud.flightOverlay)) {
      errors.push('pack.hud.flightOverlay must be flight or reflector');
    }
    if (hud.engineReadout !== undefined && !['turbine', 'propeller'].includes(hud.engineReadout)) {
      errors.push('pack.hud.engineReadout must be turbine or propeller');
    }
    if (hud.contactMarkers !== undefined) validateContactMarkers(hud.contactMarkers, errors);
    if (hud.contactMarkerMode !== undefined && !['minimal', 'full'].includes(hud.contactMarkerMode)) {
      errors.push('pack.hud.contactMarkerMode must be minimal or full');
    }
    for (const flag of ['showRwr', 'showMissiles', 'showAutopilot', 'showObjectives', 'showVesselsOnCompass']) {
      if (hud[flag] !== undefined && typeof hud[flag] !== 'boolean') {
        errors.push(`pack.hud.${flag} must be a boolean`);
      }
    }
  }
}

function validateContactMarkers(markers, errors) {
  const field = 'pack.hud.contactMarkers';
  if (!markers || typeof markers !== 'object' || Array.isArray(markers)) {
    errors.push(`${field} must be an object keyed by faction`);
    return;
  }
  for (const [faction, style] of Object.entries(markers)) {
    const path = `${field}.${faction}`;
    if (!['friendly', 'hostile', 'neutral'].includes(faction)) {
      errors.push(`${path} is an unsupported faction`);
      continue;
    }
    if (!style || typeof style !== 'object' || Array.isArray(style)) {
      errors.push(`${path} must be a style object`);
      continue;
    }
    if (typeof style.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(style.color)) {
      errors.push(`${path}.color must be a six-digit hex color`);
    }
    for (const kind of ['aircraft', 'vessel']) {
      if (style[kind] !== undefined && !['corners', 'diamond', 'rectangle'].includes(style[kind])) {
        errors.push(`${path}.${kind} must be corners, diamond, or rectangle`);
      }
    }
  }
}

export function validateCatalog(catalog, { allowPlaceholderHashes = false } = {}) {
  const errors = [];
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
    return { ok: false, errors: ['unsupported catalog'] };
  }
  if (catalog.schemaVersion !== CATALOG_SCHEMA_VERSION) {
    return { ok: false, errors: [`unsupported catalog schemaVersion "${catalog.schemaVersion ?? ''}"`] };
  }
  if (!Array.isArray(catalog.addons)) {
    return { ok: false, errors: ['catalog.addons must be an array'] };
  }
  const seen = new Map();
  for (const entry of catalog.addons) {
    if (!entry || typeof entry.id !== 'string' || !ADDON_ID.test(entry.id)
      || typeof entry.version !== 'string' || !VERSION.test(entry.version)) {
      errors.push('catalog entries need a valid id and exact version');
      continue;
    }
    validResource({ url: entry.url, sha256: entry.sha256 }, errors, `catalog ${entry.id}`);
    if (!allowPlaceholderHashes && !isLoopbackAddonUrl(entry.url) && entry.sha256 === PLACEHOLDER_SHA256) {
      errors.push(`catalog ${entry.id} must not use a placeholder sha256`);
    }
    if (seen.has(entry.id)) {
      errors.push(seen.get(entry.id) === entry.version
        ? `duplicate catalog entry for ${entry.id}@${entry.version}`
        : `conflicting pins for ${entry.id}`);
    }
    seen.set(entry.id, entry.version);
  }
  validateCatalogPack(catalog.pack, seen, errors);
  return { ok: errors.length === 0, errors };
}

export async function sha256Hex(buffer) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function pinnedEntry(catalog, id, version) {
  return catalog.addons.find(entry => entry.id === id && entry.version === version);
}

function isAbsoluteUrl(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function absoluteAddonUrl(value, baseUrl, label) {
  if (typeof value !== 'string' || !value) return value;
  if (!isAbsoluteUrl(baseUrl)) return value;
  try {
    return new URL(value, baseUrl).href;
  } catch {
    throw new Error(`${label} must be absolute or resolvable against ${baseUrl}`);
  }
}

export function normalizeManifestUrls(manifest, baseUrl) {
  if (!manifest || typeof manifest !== 'object' || !isAbsoluteUrl(baseUrl)) return manifest;
  const visit = value => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if ((key === 'url' || key === 'template') && typeof child === 'string' && child) {
        value[key] = absoluteAddonUrl(child, baseUrl, 'addon resource URL');
      } else {
        visit(child);
      }
    }
  };
  visit(manifest);
  return manifest;
}

export function normalizeCatalogUrls(catalog, catalogUrl) {
  if (!catalog || !Array.isArray(catalog.addons) || !isAbsoluteUrl(catalogUrl)) return catalog;
  for (const entry of catalog.addons) {
    if (entry && typeof entry.url === 'string' && entry.url) {
      try {
        entry.url = new URL(entry.url, catalogUrl).href;
      } catch {
        // Leave malformed URLs for validation to reject.
      }
    }
  }
  return catalog;
}

async function fetchJson(url, fetchImpl) {
  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(`manifest fetch failed (${response.status}): ${url}`);
  return response.arrayBuffer();
}

export async function resolveProfile(catalog, requestedIds, { coreVersion, fetchImpl = globalThis.fetch, catalogUrl = null } = {}) {
  const effectiveCatalog = catalogUrl ? normalizeCatalogUrls(structuredClone(catalog), catalogUrl) : catalog;
  const catalogCheck = validateCatalog(effectiveCatalog);
  if (!catalogCheck.ok) throw new Error(`invalid catalog: ${catalogCheck.errors.join('; ')}`);
  const pins = new Map();
  const visiting = new Set();

  async function resolve(id, version, depth = 0) {
    if (depth > 32) throw new Error('dependency chain too deep');
    if (pins.has(id)) {
      if (pins.get(id).version !== version) throw new Error(`conflicting versions requested for ${id}`);
      return;
    }
    if (visiting.has(id)) throw new Error(`cyclic dependency at ${id}`);
    visiting.add(id);
    const entry = pinnedEntry(effectiveCatalog, id, version);
    if (!entry) throw new Error(`no catalog pin for ${id}@${version}`);
    const manifestUrl = absoluteAddonUrl(entry.url, catalogUrl, `catalog entry ${id} URL`);
    const buffer = await fetchJson(manifestUrl, fetchImpl);
    const checksum = await sha256Hex(buffer);
    if (shouldVerifyAddonChecksum(manifestUrl, entry.sha256) && checksum !== entry.sha256) {
      throw new Error(`checksum mismatch for ${id}@${version}`);
    }
    let manifest;
    try {
      manifest = JSON.parse(new TextDecoder().decode(buffer));
    } catch {
      throw new Error(`malformed manifest for ${id}@${version}`);
    }
    normalizeManifestUrls(manifest, manifestUrl);
    const result = validateAddonManifest(manifest, { coreVersion });
    if (!result.ok) throw new Error(`invalid manifest ${id}@${version}: ${result.errors.join('; ')}`);
    if (manifest.id !== id || manifest.version !== version) throw new Error(`manifest identity mismatch for ${id}`);
    for (const dependency of manifest.dependencies) {
      await resolve(dependency.id, dependency.version, depth + 1);
    }
    visiting.delete(id);
    pins.set(id, { id, version, url: manifestUrl, sha256: entry.sha256 ?? checksum, manifest });
  }

  for (const id of requestedIds) {
    const entries = effectiveCatalog.addons.filter(entry => entry.id === id);
    if (entries.length === 0) throw new Error(`unknown addon ${id}`);
    if (entries.length > 1) throw new Error(`ambiguous catalog pin for ${id}`);
    await resolve(id, entries[0].version);
  }
  return { schemaVersion: PROFILE_SCHEMA_VERSION, coreVersion: coreVersion ?? null, pins: [...pins.values()] };
}

export function serializeProfile(profile) {
  return JSON.stringify({
    schemaVersion: PROFILE_SCHEMA_VERSION,
    coreVersion: profile.coreVersion,
    pins: profile.pins.map(({ id, version, url, sha256 }) => ({ id, version, url, sha256 })),
  });
}

export function parseProfile(json) {
  const profile = JSON.parse(json);
  if (profile?.schemaVersion !== PROFILE_SCHEMA_VERSION
    || !(profile.coreVersion === null || typeof profile.coreVersion === 'string')
    || !Array.isArray(profile.pins)) throw new Error('unsupported profile');
  const ids = new Set();
  for (const pin of profile.pins) {
    if (!pin || typeof pin.id !== 'string' || !ADDON_ID.test(pin.id)
      || typeof pin.version !== 'string' || !VERSION.test(pin.version)
      || typeof pin.url !== 'string' || !pin.url
      || (pin.sha256 !== undefined ? (typeof pin.sha256 !== 'string' || !SHA256.test(pin.sha256)) : !isChecksumOptionalUrl(pin.url))) {
      throw new Error('invalid profile pin');
    }
    if (ids.has(pin.id)) throw new Error(`duplicate profile pin ${pin.id}`);
    ids.add(pin.id);
  }
  return profile;
}
