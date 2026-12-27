import { createExtensionRegistry } from './ExtensionRegistry.js';
import { createAircraftFactoryRegistry } from './aircraftFactoryRegistry.js';
import { createCommandBus } from './CommandBus.js';
import { createUiSlotRegistry } from '../ui/UiSlotRegistry.js';
import { buildUnifiedScenarioList, isScenarioCompatible } from './unifiedScenarios.js';
import { adaptLegacyWorld } from './WorldProvider.js';
import { computeWorldHash, createSessionContract } from '../multiplayer/compatibility.js';

/**
 * Pure, WebGL-free simulator host kernel unifying the extension registry,
 * aircraft capability/factory registry, command bus, UI slot registry,
 * unified scenario list, WorldProvider adapter, and deterministic worldHash.
 */
export function createSimulatorKernel({
  aircraftFactories = {},
  spawnScenarios = {},
  devScenarios = {},
  onCommandError = null,
} = {}) {
  const extensions = createExtensionRegistry();
  const commands = createCommandBus({ onError: onCommandError });
  const uiSlots = createUiSlotRegistry();
  const aircraft = createAircraftFactoryRegistry({
    registry: extensions,
    factories: aircraftFactories,
  });

  function getUnifiedScenarios() {
    const addonScenarios = extensions.list('scenarios').filter(entry => entry.source === 'addon');
    return buildUnifiedScenarioList({
      spawnScenarios,
      devScenarios,
      addonScenarios,
    });
  }

  function findCompatibleScenarios(criteria = {}) {
    return getUnifiedScenarios().filter(scenario => isScenarioCompatible(scenario, criteria));
  }

  function registerCoreCommands(handlers = {}) {
    for (const [id, fn] of Object.entries(handlers)) {
      if (typeof fn === 'function') {
        commands.register(id, fn, { owner: 'core', replace: true });
      }
    }
    return commands.list();
  }

  function getWorldHash() {
    return computeWorldHash(extensions.simulationEntries());
  }

  async function getSessionContract({ onlyWhenAddonsActive = false } = {}) {
    if (onlyWhenAddonsActive && extensions.simulationEntries({ includeCore: false }).length === 0) {
      return createSessionContract({ worldHash: null });
    }
    const worldHash = await getWorldHash();
    return createSessionContract({ worldHash });
  }

  function adaptActiveWorld({ id, terrain = null, airport = null, ...optional }) {
    return adaptLegacyWorld({
      id: id || 'default',
      terrain,
      airport,
      ...optional,
    });
  }

  function syncAddonAircraft(descriptors = [], { owner = 'addon-pack' } = {}) {
    extensions.unregisterByOwner(owner);
    const list = Array.isArray(descriptors) ? descriptors : [...descriptors];
    let count = 0;
    for (const descriptor of list) {
      if (!descriptor?.id) continue;
      extensions.register('aircraft', {
        id: descriptor.id,
        version: descriptor.version ?? '1.0.0',
        sha256: descriptor.sha256 ?? null,
        capabilities: Array.isArray(descriptor.capabilities) ? descriptor.capabilities : [],
        scope: 'simulation',
      }, { owner, replace: true });
      count += 1;
    }
    return count;
  }

  function syncAddonPack(addonPack, { owner = 'addon-pack-content' } = {}) {
    extensions.unregisterByOwner(owner);
    if (!addonPack || typeof addonPack !== 'object') return 0;
    let count = 0;
    for (const scenario of addonPack.scenarios ?? []) {
      const id = scenario?.packId ?? scenario?.id;
      if (!id) continue;
      extensions.register('scenarios', {
        id,
        version: scenario.version ?? '1.0.0',
        sha256: scenario.sha256 ?? null,
        source: 'addon',
        scope: 'simulation',
        compatibility: scenario.compatibility ?? {},
      }, { owner, replace: true });
      count += 1;
    }
    for (const region of addonPack.regions ?? []) {
      const id = region?.packId ?? region?.id;
      if (!id) continue;
      extensions.register('worlds', {
        id,
        version: region.version ?? '1.0.0',
        sha256: region.sha256 ?? null,
        scope: 'simulation',
      }, { owner, replace: true });
      count += 1;
    }
    for (const vessel of addonPack.vessels ?? []) {
      const id = vessel?.packId ?? vessel?.id;
      if (!id) continue;
      extensions.register('vessels', {
        id,
        version: vessel.version ?? '1.0.0',
        sha256: vessel.sha256 ?? null,
        scope: 'simulation',
      }, { owner, replace: true });
      count += 1;
    }
    return count;
  }

  return Object.freeze({
    extensions,
    commands,
    uiSlots,
    aircraft,
    getUnifiedScenarios,
    findCompatibleScenarios,
    registerCoreCommands,
    getWorldHash,
    getSessionContract,
    adaptActiveWorld,
    syncAddonAircraft,
    syncAddonPack,
  });
}
