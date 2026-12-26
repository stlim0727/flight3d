/**
 * Named UI contribution slot registry with deterministic priority/essential
 * ordering and context predicates (`when(ctx)`).
 * Complements `src/addons/flightUiControllerProtocol.js` for both built-in
 * panels and addon-contributed UI widgets.
 */

export const UI_SLOTS = Object.freeze([
  'lobby.cards',
  'lobby.actions',
  'toolbar.primary',
  'toolbar.overflow',
  'hud.topLeft',
  'hud.topCenter',
  'hud.topRight',
  'hud.bottomCenter',
  'overlay.modal',
  'settings.sections',
  'dev.panels',
]);

function compareContributions(a, b) {
  if (a.essential !== b.essential) return a.essential ? -1 : 1;
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.order !== b.order) return a.order - b.order;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function createUiSlotRegistry() {
  const slots = new Map(UI_SLOTS.map(slot => [slot, new Map()]));

  function register(descriptor, { owner = 'core', replace = true } = {}) {
    if (!descriptor || typeof descriptor !== 'object') {
      throw new Error('UI contribution descriptor must be an object');
    }
    if (typeof descriptor.id !== 'string' || descriptor.id.trim().length === 0) {
      throw new Error('UI contribution requires a non-empty string id');
    }
    const slotMap = slots.get(descriptor.slot);
    if (!slotMap) {
      throw new Error(`Unknown UI slot "${descriptor.slot}"`);
    }
    if (slotMap.has(descriptor.id) && !replace) {
      throw new Error(`Duplicate UI contribution "${descriptor.id}" in slot "${descriptor.slot}"`);
    }
    const record = Object.freeze({
      ...descriptor,
      owner,
      essential: Boolean(descriptor.essential),
      priority: Number.isFinite(descriptor.priority) ? descriptor.priority : 0,
      order: Number.isFinite(descriptor.order) ? descriptor.order : 0,
      when: typeof descriptor.when === 'function' ? descriptor.when : null,
      scope: 'ui',
    });
    slotMap.set(record.id, record);
    return record;
  }

  function unregister(slot, id) {
    const slotMap = slots.get(slot);
    return slotMap ? slotMap.delete(id) : false;
  }

  function unregisterByOwner(owner) {
    let removed = 0;
    for (const slotMap of slots.values()) {
      for (const [id, record] of slotMap) {
        if (record.owner === owner) {
          slotMap.delete(id);
          removed += 1;
        }
      }
    }
    return removed;
  }

  function resolve(slot, context = {}) {
    const slotMap = slots.get(slot);
    if (!slotMap) {
      throw new Error(`Unknown UI slot "${slot}"`);
    }
    const visible = [];
    for (const record of slotMap.values()) {
      if (!record.when) {
        visible.push(record);
        continue;
      }
      try {
        if (record.when(context)) visible.push(record);
      } catch {
        // Isolate broken predicates so other panels keep rendering.
      }
    }
    return visible.sort(compareContributions);
  }

  return Object.freeze({
    register,
    unregister,
    unregisterByOwner,
    resolve,
    slots: UI_SLOTS,
  });
}
