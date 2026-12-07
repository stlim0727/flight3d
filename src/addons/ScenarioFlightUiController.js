import { loadApprovedAddonBehavior } from './runtime/loadApprovedAddonBehavior.js';
import {
  FLIGHT_UI_CONTROLLER_ABI_VERSION,
  FLIGHT_UI_CONTROLLER_KIND,
  MAX_FLIGHT_UI_MESSAGE_BYTES,
  MAX_FLIGHT_UI_SOURCE_BYTES,
  validateFlightUiCapabilities,
  validateFlightUiPanelCommand,
} from './flightUiControllerProtocol.js';
import { createDeclarativeFlightUiPanel } from '../ui/addonFlightUiRenderer.js';

export async function loadScenarioFlightUiController(descriptor, {
  signal,
  fetchImpl,
  cryptoImpl,
  createWorker,
  approvalUrls,
} = {}) {
  if (!descriptor || descriptor.abiVersion !== FLIGHT_UI_CONTROLLER_ABI_VERSION
    || descriptor.kind !== FLIGHT_UI_CONTROLLER_KIND
    || !validateFlightUiCapabilities(descriptor.capabilities)) {
    throw new Error('invalid-ui-controller-descriptor');
  }
  return loadApprovedAddonBehavior(descriptor, signal, {
    maxSourceBytes: MAX_FLIGHT_UI_SOURCE_BYTES,
    maxMessageBytes: MAX_FLIGHT_UI_MESSAGE_BYTES,
    createWorker,
    fetchImpl,
    cryptoImpl,
    approvalUrls,
  });
}

export function createScenarioFlightUiController(module, descriptor, {
  seed = 1,
  flightUi = null,
  onCapabilityAction = null,
  onFoldChange = null,
  onFallback = null,
  owner = 'addon-ui-controller',
  priority,
  stepIntervalTicks = 24,
} = {}) {
  const declaredCapabilities = new Set(descriptor?.capabilities ?? []);
  const effectivePriority = priority ?? (descriptor?.replaceDefaultUi !== false ? 500 : 450);
  const tickStride = Number.isInteger(stepIntervalTicks) && stepIntervalTicks > 0 ? stepIntervalTicks : 24;

  let active = true;
  let handle;
  let panel = null;
  let lastObservationSig = null;
  let lastTickBucket = null;
  let inFlight = false;
  let pendingStep = null;
  const pendingEvents = [];
  let drainPromise = null;

  const dispose = () => {
    if (!active) return;
    active = false;
    pendingStep = null;
    pendingEvents.length = 0;
    try {
      if (handle !== undefined) module.dispose(handle);
    } catch {
      /* host teardown remains authoritative */
    }
    handle = undefined;
    panel?.dispose?.();
    panel = null;
    flightUi?.setPanels?.(owner);
  };

  const fail = error => {
    if (!active) return;
    dispose();
    onFallback?.(error);
  };

  const applyCommand = command => {
    if (!active) return;
    const validation = validateFlightUiPanelCommand(command, declaredCapabilities);
    if (!validation.ok) {
      fail(new Error(validation.error));
      return;
    }
    if (validation.command === null) return;
    if (!panel) {
      panel = createDeclarativeFlightUiPanel({
        id: 'addon-ui-controller',
        ...validation.command,
        priority: effectivePriority,
      }, {
        flightUi,
        onAction: handleAction,
        onFoldChange,
      });
      flightUi?.setPanels?.(owner, [panel.panelDescriptor]);
    } else {
      panel.update(validation.command);
    }
  };

  const runQueue = async () => {
    try {
      while (active && (pendingEvents.length > 0 || pendingStep !== null)) {
        if (pendingEvents.length > 0) {
          const eventPayload = pendingEvents.shift();
          const command = await module.event(handle, eventPayload);
          if (!active) return;
          applyCommand(command);
          continue;
        }
        const next = pendingStep;
        pendingStep = null;
        const command = await module.step(handle, next.tick, next.observation);
        if (!active) return;
        applyCommand(command);
      }
    } catch (error) {
      fail(error);
    } finally {
      inFlight = false;
      drainPromise = null;
    }
  };

  const scheduleDrain = () => {
    if (!active || inFlight) return drainPromise ?? Promise.resolve();
    inFlight = true;
    drainPromise = runQueue();
    return drainPromise;
  };

  const handleAction = action => {
    if (!active || !action) return;
    if (action.capability) {
      if (!declaredCapabilities.has(action.capability)) {
        fail(new Error(`undeclared action capability: ${action.capability}`));
        return;
      }
      onCapabilityAction?.(action.capability, { actionId: action.id });
      return;
    }
    pendingEvents.push({ type: 'ui-action', actionId: action.id });
    void scheduleDrain();
  };

  try {
    handle = module.create({
      kind: descriptor?.kind ?? FLIGHT_UI_CONTROLLER_KIND,
      capabilities: [...declaredCapabilities],
    }, seed);
  } catch (error) {
    fail(error);
  }

  return {
    maybeStep(tick, observation, { force = false } = {}) {
      if (!active) return Promise.resolve();
      const sig = JSON.stringify(observation);
      const tickBucket = Number.isFinite(tick) ? Math.floor(tick / tickStride) : lastTickBucket;
      if (!force && sig === lastObservationSig && tickBucket === lastTickBucket) {
        return drainPromise ?? Promise.resolve();
      }
      lastObservationSig = sig;
      lastTickBucket = tickBucket;
      pendingStep = { tick, observation };
      return scheduleDrain();
    },
    dispatchUiAction(actionId) {
      if (!active || typeof actionId !== 'string' || !actionId) return Promise.resolve();
      pendingEvents.push({ type: 'ui-action', actionId });
      return scheduleDrain();
    },
    setFolded(folded) {
      panel?.setFolded(folded);
    },
    isActive: () => active,
    getPanel: () => panel,
    whenIdle: () => drainPromise ?? Promise.resolve(),
    dispose,
  };
}
