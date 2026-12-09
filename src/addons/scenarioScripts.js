import { createAddonBehaviorWorker } from './runtime/addonBehaviorWorker.js';
import { loadVerifiedAddonSource } from './runtime/loadVerifiedAddonSource.js';
import { ENTITY_CAPABILITIES, validateEntityOperations, validateScriptEntityAssets } from './scenarioEntityProtocol.js';
import { SCENARIO_CUE_CAPABILITIES, validateScenarioCues } from './scenarioCueProtocol.js';
import { validateFlightUiPanelCommand } from './flightUiControllerProtocol.js';

/**
 * Tier-0 scenario scripts: sandboxed QuickJS guests with capability-scoped,
 * `world.*` observations and host-validated commands. Containment
 * comes from the Worker/WASM boundary and the limits below, not from the
 * central behavior-approvals allowlist. Ranked/certified modes must skip them.
 */
export const SCENARIO_SCRIPT_KIND = 'scenario-script';
export const SCENARIO_SCRIPT_ABI_VERSION = 1;
export const MAX_SCENARIO_SCRIPT_SOURCE_BYTES = 16 * 1024;
export const MAX_SCENARIO_SCRIPT_MESSAGE_BYTES = 64 * 1024;
export const MAX_SCENARIO_SCRIPTS = 4;
export const MAX_WORLD_TRACKS = 8;
export const SCRIPT_STEP_HZ = 10;
export const SCRIPT_MAX_CONSECUTIVE_FAULTS = 3;

export const SCRIPT_WORLD_CAPABILITIES = Object.freeze([
  'world.clock', 'world.player', 'world.aircraft', 'world.vessels', 'world.raid', 'world.soundAssets',
]);
export const SCRIPT_WRITE_CAPABILITIES = Object.freeze(['flightUi.panel.set', 'raid.cover', ...ENTITY_CAPABILITIES, ...SCENARIO_CUE_CAPABILITIES]);
export const ALL_SCRIPT_CAPABILITIES = Object.freeze([
  ...SCRIPT_WORLD_CAPABILITIES, ...SCRIPT_WRITE_CAPABILITIES,
]);

const MPS_PER_KNOT = 0.514444;
const SCRIPT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SHA256 = /^[a-f0-9]{64}$/;

export function validateScenarioScriptCapabilities(capabilities) {
  return Array.isArray(capabilities) && capabilities.length > 0
    && new Set(capabilities).size === capabilities.length
    && capabilities.every(cap => ALL_SCRIPT_CAPABILITIES.includes(cap));
}

/** Manifest-level validation, shared by the add-on contract. Returns error strings. */
export function validateScenarioScripts(scripts) {
  if (!Array.isArray(scripts) || scripts.length === 0 || scripts.length > MAX_SCENARIO_SCRIPTS) {
    return [`scenario.scripts must be an array of 1-${MAX_SCENARIO_SCRIPTS} scripts`];
  }
  const errors = [];
  const ids = new Set();
  scripts.forEach((script, index) => {
    const where = `scenario.scripts[${index}]`;
    if (!script || typeof script !== 'object' || Array.isArray(script)
      || script.kind !== SCENARIO_SCRIPT_KIND
      || script.abiVersion !== SCENARIO_SCRIPT_ABI_VERSION
      || typeof script.id !== 'string' || !SCRIPT_ID.test(script.id)
      || typeof script.url !== 'string' || !/^https:\/\//.test(script.url)
      || typeof script.sha256 !== 'string' || !SHA256.test(script.sha256)
      || !validateScenarioScriptCapabilities(script.capabilities)) {
      errors.push(`${where} requires a pinned ${SCENARIO_SCRIPT_KIND} v${SCENARIO_SCRIPT_ABI_VERSION} with id, https url, sha256 and known capabilities`);
      return;
    }
    if ((script.entityAssets !== undefined || script.capabilities.includes('entities.spawn'))
      && (!script.capabilities.includes('entities.spawn') || !validateScriptEntityAssets(script.entityAssets))) {
      errors.push(`${where}.entityAssets requires entities.spawn and 1–8 uniquely named HTTPS assets with SHA-256 pins`);
    }
    if (ids.has(script.id)) errors.push(`${where}.id must be unique`);
    ids.add(script.id);
  });
  return errors;
}

const round = (value, digits = 1) => {
  const scale = 10 ** digits;
  return Number.isFinite(value) ? Math.round(value * scale) / scale : null;
};

/**
 * Build the observation for one script from the live simulator. Only
 * granted channels are populated; payloads are plain, rounded and bounded.
 */
export function buildScriptObservation(sim, capabilities, { tick, elapsedSec, status = 'active' } = {}) {
  const granted = new Set(capabilities);
  const observation = {};
  if (granted.has('world.clock')) {
    observation.clock = { tick, elapsedSec: round(elapsedSec, 2), status };
  }
  if (granted.has('world.soundAssets')) {
    observation.soundAssets = (sim.addonScenarioRunner?.scenario?.soundAssets ?? [])
      .filter(asset => asset?.id && typeof asset.id === 'string')
      .map(asset => ({ id: asset.id }));
  }
  if (granted.has('world.raid')) {
    const raid = sim.missileCombat?.raid;
    const vessel = sim.addonVessels?.vessels?.find(item => item.id === raid?.rules?.vesselId);
    observation.raid = raid?.observation(vessel) ?? null;
  }
  const player = sim.position;
  if (granted.has('world.player') && player) {
    observation.player = {
      x: round(player.x), y: round(player.y), z: round(player.z),
      speedMps: round(sim.linearVelocity?.length?.() ?? 0),
      onGround: Boolean(sim.telemetry?.onGround),
    };
  }
  const nearest = (items, pose) => items
    .map(item => ({ item, pose: pose(item) }))
    .filter(entry => entry.pose && Number.isFinite(entry.pose.x) && Number.isFinite(entry.pose.z))
    .map(entry => ({
      ...entry,
      d2: player ? (entry.pose.x - player.x) ** 2 + (entry.pose.z - player.z) ** 2 : 0,
    }))
    .sort((a, b) => a.d2 - b.d2)
    .slice(0, MAX_WORLD_TRACKS);
  if (granted.has('world.aircraft')) {
    const targets = (sim.missileCombat?.targets ?? []).filter(target => target.alive !== false);
    observation.aircraft = nearest(targets, target => target.position).map(({ item, pose }) => ({
      id: String(item.id ?? ''),
      hostile: item.hostile !== false,
      x: round(pose.x), y: round(pose.y), z: round(pose.z),
    }));
  }
  if (granted.has('world.vessels')) {
    observation.vessels = nearest(sim.addonVessels?.vessels ?? [], vessel => vessel.position).map(({ item, pose }) => ({
      id: String(item.id ?? ''),
      x: round(pose.x), y: round(pose.y), z: round(pose.z),
      headingDeg: round(item.headingDeg),
      speedKnots: round((item.speedMps ?? 0) / MPS_PER_KNOT),
      ...(item.antiAir?.length ? { antiAir: item.antiAir.map(battery => ({
        id: battery.id,
        mount: { ...battery.mount },
        aim: battery.aim ? { ...battery.aim } : null,
        lastBurst: battery.lastBurst ? { ...battery.lastBurst } : null,
      })) } : {}),
    }));
  }
  return observation;
}

const COMMAND_KEYS = new Set(['panel', 'entities', 'fx', 'sounds']);

/** Validate a script command; undeclared channels are rejected, not ignored. */
export function validateScriptCommand(command, capabilities, assets = []) {
  if (command === null || command === undefined) return { ok: true, command: {} };
  if (typeof command !== 'object' || Array.isArray(command)) {
    return { ok: false, error: 'script command must be an object' };
  }
  for (const key of Object.keys(command)) {
    if (!COMMAND_KEYS.has(key)) return { ok: false, error: `disallowed script command: ${key}` };
  }
  const result = {};
  if (command.panel !== undefined) {
    if (!capabilities.includes('flightUi.panel.set')) {
      return { ok: false, error: 'panel command requires flightUi.panel.set' };
    }
    const actions = command.panel?.actions;
    if (Array.isArray(actions) && actions.length && (!capabilities.includes('raid.cover')
      || actions.some(action => action?.capability !== 'raid.cover'))) {
      return { ok: false, error: 'unsupported or undeclared script panel action' };
    }
    const panel = validateFlightUiPanelCommand(command.panel, capabilities.includes('raid.cover') ? ['raid.cover'] : []);
    if (!panel.ok) return panel;
    result.panel = panel.command;
  }
  if (command.entities !== undefined) {
    result.entities = validateEntityOperations(command.entities, capabilities, assets);
    if (!result.entities) return { ok: false, error: 'invalid or disallowed entity operations' };
  }
  if (!validateScenarioCues(command, capabilities, result)) {
    return { ok: false, error: 'invalid or disallowed scenario cues' };
  }
  return { ok: true, command: result };
}

/** Fetch a digest-pinned script. No central approval list: see the module comment. */
export async function loadScenarioScript(descriptor, { signal, fetchImpl, cryptoImpl, createWorker } = {}) {
  if (validateScenarioScripts([descriptor]).length > 0) throw new Error('invalid-scenario-script-descriptor');
  const doFetch = fetchImpl ?? globalThis.fetch;
  const source = await loadVerifiedAddonSource(descriptor, {
    maxBytes: MAX_SCENARIO_SCRIPT_SOURCE_BYTES,
    cryptoImpl,
    fetchImpl: url => doFetch(url, { signal, credentials: 'omit', redirect: 'error' }),
  });
  return createAddonBehaviorWorker(source, {
    ...(createWorker ? { createWorker } : {}),
    maxSourceBytes: MAX_SCENARIO_SCRIPT_SOURCE_BYTES,
    maxMessageBytes: MAX_SCENARIO_SCRIPT_MESSAGE_BYTES,
  });
}

/**
 * Host for one script. Steps are serialized (at most one in flight, latest
 * observation wins), commands are validated, and repeated faults disable the
 * script without affecting the flight.
 */
export function createScenarioScriptHost(module, descriptor, {
  seed = 1,
  onCommand = () => {},
  onDisabled = () => {},
  maxFaults = SCRIPT_MAX_CONSECUTIVE_FAULTS,
} = {}) {
  const capabilities = [...descriptor.capabilities];
  let active = true;
  let handle;
  let inFlight = null;
  let pending = null;
  const checkpointWaiters = [];
  let faults = 0;

  const dispose = () => {
    if (!active) return;
    active = false;
    pending = null;
    for (const waiter of checkpointWaiters.splice(0)) waiter.resolve(null);
    try { if (handle !== undefined) module.dispose(handle); } catch { /* host teardown is authoritative */ }
    handle = undefined;
  };
  const disable = error => {
    if (!active) return;
    dispose();
    onDisabled(error);
  };
  const drain = async () => {
    try {
      while (active && (pending || checkpointWaiters.length > 0)) {
        if (checkpointWaiters.length > 0) {
          const waiter = checkpointWaiters.shift();
          try { waiter.resolve(await module.takeSnapshot(handle)); } catch (error) { waiter.reject(error); }
          continue;
        }
        const next = pending;
        pending = null;
        try {
          const raw = await module.step(handle, next.tick, next.observation, { checkpoint: false });
          if (!active) return;
          const validation = validateScriptCommand(raw, capabilities, descriptor.entityAssets);
          if (!validation.ok) { disable(new Error(validation.error)); return; }
          faults = 0;
          onCommand(validation.command, descriptor);
        } catch (error) {
          faults += 1;
          if (faults >= maxFaults) { disable(error); return; }
        }
      }
    } finally {
      inFlight = null;
    }
  };

  try {
    handle = module.create({ kind: SCENARIO_SCRIPT_KIND, id: descriptor.id, capabilities }, seed);
  } catch (error) {
    disable(error);
  }

  return {
    step(tick, observation) {
      if (!active) return Promise.resolve();
      pending = { tick, observation };
      inFlight ??= drain();
      return inFlight;
    },
    /** Checkpoint on demand, serialized with steps on the Worker transport. */
    checkpoint() {
      if (!active) return Promise.resolve(null);
      const result = new Promise((resolve, reject) => checkpointWaiters.push({ resolve, reject }));
      inFlight ??= drain();
      return result;
    },
    isActive: () => active,
    whenIdle: () => inFlight ?? Promise.resolve(),
    dispose,
  };
}
