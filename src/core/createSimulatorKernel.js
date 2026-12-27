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
  });
}
