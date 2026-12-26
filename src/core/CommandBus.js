/**
 * Deterministic, fault-isolated command bus.
 * UI buttons, keyboard shortcuts, touch controls, replay controls, and Tier-2
 * sandboxed addon messages can all invoke named commands through one boundary.
 */

export function createCommandBus({ onError = null } = {}) {
  const handlers = new Map();
  const listeners = new Set();

  function register(commandId, handler, { owner = 'core', replace = false } = {}) {
    if (typeof commandId !== 'string' || commandId.trim().length === 0) {
      throw new Error('Command id must be a non-empty string');
    }
    if (typeof handler !== 'function') {
      throw new Error(`Command "${commandId}" handler must be a function`);
    }
    if (handlers.has(commandId) && !replace) {
      throw new Error(`Duplicate command "${commandId}"`);
    }
    handlers.set(commandId, { id: commandId, handler, owner });
    return () => unregister(commandId);
  }

  function unregister(commandId) {
    return handlers.delete(commandId);
  }

  function unregisterByOwner(owner) {
    let removed = 0;
    for (const [id, entry] of handlers) {
      if (entry.owner === owner) {
        handlers.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  function execute(commandId, payload = undefined) {
    const entry = handlers.get(commandId);
    if (!entry) {
      return { ok: false, error: 'unknown-command', commandId };
    }
    try {
      const value = entry.handler(payload);
      for (const listener of listeners) {
        try {
          listener({ commandId, payload, ok: true });
        } catch {
          // Observer errors must not break command execution.
        }
      }
      return { ok: true, value };
    } catch (error) {
      onError?.(commandId, error);
      for (const listener of listeners) {
        try {
          listener({ commandId, payload, ok: false, error });
        } catch {
          // Observer errors must not break command execution.
        }
      }
      return { ok: false, error: error?.message ?? String(error), commandId };
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new Error('CommandBus listener must be a function');
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function list() {
    return [...handlers.keys()].sort();
  }

  return Object.freeze({
    register,
    unregister,
    unregisterByOwner,
    execute,
    subscribe,
    list,
    has: id => handlers.has(id),
  });
}
